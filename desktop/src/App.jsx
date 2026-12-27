import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import mermaid from 'mermaid'

/* global __APP_VERSION__ */
const APP_VERSION = __APP_VERSION__
const EMPTY_SYNC = { configured: false, lastSyncAt: 0, lastError: null }
const TAG_RE = /#([\p{L}\p{N}_-]{1,32})/gu
const THEME_KEY = 'quick-memo.theme'
import { parseReminder, reminderAt } from './reminders.js'
const HIDE_REMINDERS_KEY = 'quick-memo.hideReminders'

function tagsOf(text) {
  const visible = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')
  const found = new Set()
  for (const match of visible.matchAll(TAG_RE)) found.add(match[1])
  return [...found]
}

function tagCounts(notes) {
  const counts = new Map()
  for (const note of notes) {
    for (const tag of tagsOf(note.text)) counts.set(tag, (counts.get(tag) || 0) + 1)
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
}

function noteDayKey(value) {
  const date = new Date(value)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function dayLabel(value) {
  const date = new Date(value)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((startToday - start) / 86400000)
  if (days === 0) return '今天'
  if (days === 1) return '昨天'
  return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }).format(date)
}

function groupNotes(notes) {
  const groups = []
  const index = new Map()
  for (const note of notes) {
    const key = noteDayKey(note.createdAt)
    let group = index.get(key)
    if (!group) {
      group = { key, at: note.createdAt, notes: [] }
      index.set(key, group)
      groups.push(group)
    }
    group.notes.push(note)
  }
  return groups
}

function readReminderState() {
  try {
    const value = JSON.parse(window.localStorage.getItem('quick-memo.reminders.v1') || '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function readTheme() {
  try {
    const value = window.localStorage.getItem(THEME_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

function readHideReminders() {
  try {
    return window.localStorage.getItem(HIDE_REMINDERS_KEY) === '1'
  } catch {
    return false
  }
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text)
    return
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const copied = document.execCommand('copy')
  document.body.removeChild(area)
  if (!copied) throw new Error('copy failed')
}

function guessHost(email) {
  const domain = String(email || '').split('@').pop().toLowerCase()
  if (!domain.includes('.')) return ''
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'imap.gmail.com'
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') return 'imap.mail.me.com'
  if (domain === 'qq.com' || domain === 'foxmail.com' || domain === 'vip.qq.com') return 'imap.qq.com'
  if (domain === '163.com' || domain === '126.com' || domain === 'yeah.net') return 'imap.163.com'
  if (domain === 'outlook.com' || domain === 'hotmail.com' || domain === 'live.com') return 'outlook.office365.com'
  return `imap.${domain}`
}

function relativeTime(value) {
  if (!value) return '从未同步'
  const seconds = Math.max(0, Math.round((Date.now() - value) / 1000))
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  return new Date(value).toLocaleString()
}

let mermaidRenderId = 0

function encodeBase64(value) {
  const bytes = new TextEncoder().encode(String(value || ''))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function decodeBase64(value) {
  const binary = atob(String(value || ''))
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function cleanSvgLinks(markup) {
  const host = document.createElement('div')
  host.innerHTML = String(markup || '')
  for (const element of host.querySelectorAll('svg, svg *')) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      const value = attribute.value.trim()
      if (name.startsWith('on') || /javascript:|data:text\/html/i.test(value)) {
        element.removeAttribute(attribute.name)
        continue
      }
      if (name === 'href' || name === 'xlink:href') {
        if (value && !value.startsWith('#')) element.removeAttribute(attribute.name)
        continue
      }
      if (/(?:@import|expression\s*\(|-moz-binding)/i.test(value)) {
        element.removeAttribute(attribute.name)
        continue
      }
      const urls = [...value.matchAll(/url\s*\(\s*['\"]?([^)'\"]+)/gi)]
      if (urls.some((match) => !String(match[1] || '').trim().startsWith('#')))
        element.removeAttribute(attribute.name)
    }
  }
  for (const style of [...host.querySelectorAll('svg style')]) {
    if (/(?:@import|expression\s*\(|javascript:|-moz-binding)/i.test(style.textContent || '')) {
      style.remove()
      continue
    }
    const urls = [...String(style.textContent || '').matchAll(/url\s*\(\s*['\"]?([^)'\"]+)/gi)]
    if (urls.some((match) => !String(match[1] || '').trim().startsWith('#'))) style.remove()
  }
  return host.innerHTML
}

function sanitizeMarkdownHtml(markup) {
  const clean = DOMPurify.sanitize(String(markup || ''), {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'image'],
  })
  return cleanSvgLinks(clean)
}

function sanitizeMermaidSvg(markup) {
  return sanitizeMarkdownHtml(markup)
}

function markdownToHtml(text) {
  let source = String(text || '').replace(
    /!\[([^\]]*)\]\(dsh-image:[^)]+\)/g,
    (_match, alt) => `*[图片：${alt || '附件'}]*`,
  )
  source = source.replace(/^```mermaid[^\n]*\n([\s\S]*?)^```[ \t]*(.*)$/gim, (_match, code, suffix) => {
    return `<div class="qm-mermaid-source" data-mermaid="${encodeBase64(code)}"></div>${suffix ? `\n${suffix}` : ''}`
  })
  source = source.replace(/^```(?:svg|xml)[^\n]*\n([\s\S]*?)^```[ \t]*(.*)$/gim, (_match, code, suffix) => {
    return `<div class="qm-svg-source" data-svg="${encodeBase64(code)}"></div>${suffix ? `\n${suffix}` : ''}`
  })
  source = source.replace(/<svg\b[\s\S]*?<\/svg>/gi, (markup) => {
    return `<div class="qm-svg-source" data-svg="${encodeBase64(markup)}"></div>`
  })
  const html = marked.parse(source, { gfm: true, breaks: true })
  return sanitizeMarkdownHtml(typeof html === 'string' ? html : String(html))
}

function MarkdownBody({ text, className = 'note-body', themeName = 'system' }) {
  const html = useMemo(() => markdownToHtml(text), [text])
  const rootRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    const root = rootRef.current
    if (root) root.innerHTML = html
    const svgPlaceholders = Array.from(root?.querySelectorAll('[data-svg]') || [])
    for (const placeholder of svgPlaceholders) {
      let source = ''
      try { source = decodeBase64(placeholder.getAttribute('data-svg')) } catch { source = '' }
      const clean = sanitizeMarkdownHtml(source)
      const holder = document.createElement('div')
      holder.className = 'qm-svg-block'
      if (clean.includes('<svg')) holder.innerHTML = clean
      else {
        const pre = document.createElement('pre')
        const code = document.createElement('code')
        code.textContent = source
        pre.appendChild(code)
        holder.appendChild(pre)
      }
      placeholder.replaceWith(holder)
    }
    const placeholders = Array.from(root?.querySelectorAll('[data-mermaid]') || [])
    if (!placeholders.length) return undefined

    // Diagrams are authored for a light canvas; keep Mermaid on the light
    // theme even in dark mode so its lines and labels stay readable.
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'default',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
    })

    for (const placeholder of placeholders) {
      const code = (() => {
        try { return decodeBase64(placeholder.getAttribute('data-mermaid')) }
        catch { return '' }
      })()
      const container = document.createElement('div')
      container.className = 'qm-mermaid'
      placeholder.replaceWith(container)
      if (!code.trim()) {
        container.textContent = 'Mermaid 内容为空'
        continue
      }

      mermaidRenderId += 1
      const renderId = `quick-memo-mermaid-${mermaidRenderId}`
      Promise.resolve()
        .then(() => mermaid.parse(code))
        .then(() => mermaid.render(renderId, code))
        .then((result) => {
          if (cancelled || !container.isConnected) return
          const safe = sanitizeMermaidSvg(result?.svg || '')
          if (!safe || !safe.includes('<svg')) throw new Error('Mermaid 图无法安全显示')
          container.innerHTML = safe
        })
        .catch((error) => {
          if (cancelled || !container.isConnected) return
          container.classList.add('qm-mermaid-error')
          const message = document.createElement('div')
          message.className = 'qm-mermaid-message'
          message.textContent = `Mermaid 解析失败：${String(error?.message || error)}`
          const pre = document.createElement('pre')
          const codeNode = document.createElement('code')
          codeNode.textContent = code
          pre.appendChild(codeNode)
          container.replaceChildren(message, pre)
        })
    }

    return () => { cancelled = true }
  }, [html])

  return <div ref={rootRef} className={className} dangerouslySetInnerHTML={{ __html: html }} />
}

function SvgIcon({ children, size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
}
function InfoIcon() { return <SvgIcon><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></SvgIcon> }
function BellIcon() { return <SvgIcon><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></SvgIcon> }
function CopyIcon() { return <SvgIcon><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></SvgIcon> }
function EditIcon() { return <SvgIcon><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/><path d="m13.5 7.5 3 3"/></SvgIcon> }
function DeleteIcon() { return <SvgIcon><path d="M4 7h16M9.5 7V5.2A1.2 1.2 0 0 1 10.7 4h2.6a1.2 1.2 0 0 1 1.2 1.2V7M6.5 7l.8 12.1A1.9 1.9 0 0 0 9.2 21h5.6a1.9 1.9 0 0 0 1.9-1.9L17.5 7M10.5 11v6M13.5 11v6"/></SvgIcon> }
function SearchIcon() { return <SvgIcon><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/></SvgIcon> }
function RefreshIcon() { return <SvgIcon><path d="M20 11a8 8 0 1 0-2.3 6.2"/><path d="M20 4v7h-7"/></SvgIcon> }
function GearIcon() { return <SvgIcon><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-1.7 1.7-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.56V20h-2.4v-.09a1.7 1.7 0 0 0-1-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06-1.7-1.7.06-.06A1.7 1.7 0 0 0 8.6 15a1.7 1.7 0 0 0-1.56-1H7v-2h.04a1.7 1.7 0 0 0 1.56-1 1.7 1.7 0 0 0-.34-1.87L8.2 9.07l1.7-1.7.06.06a1.7 1.7 0 0 0 1.87.34 1.7 1.7 0 0 0 1-1.56V6h2.4v.21a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06 1.7 1.7-.06.06A1.7 1.7 0 0 0 19.4 11c.26.6.86 1 1.56 1H21v2h-.04c-.7 0-1.3.4-1.56 1Z"/></SvgIcon> }
function AlarmIcon() { return <SvgIcon><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></SvgIcon> }

const NoteCard = memo(function NoteCard({ note, onEdit, onDelete, onTag, onCopy, onRequestDelete, confirmDeleteId, deletingId, themeName }) {
  const tags = useMemo(() => tagsOf(note.text), [note.text])
  const due = useMemo(() => reminderAt(note.text), [note.text])
  const overdue = due !== null && due < Date.now()
  const confirming = confirmDeleteId === note.id
  const deleting = deletingId === note.id
  return (
    <article className={"note" + (overdue ? " overdue" : "")}>
      <MarkdownBody text={note.text} themeName={themeName} />
      {tags.length > 0 ? (
        <div className="note-tags">
          {tags.map((tag) => (
            <button type="button" className="tag-chip" key={tag} onClick={() => onTag(tag)}>
              #{tag}
            </button>
          ))}
        </div>
      ) : null}
      <footer className="note-foot">
        <time title={new Date(note.updatedAt).toLocaleString()}>{relativeTime(note.updatedAt)}</time>
        {overdue ? <span className="overdue-badge">提醒已过期</span> : null}
        <div className="note-actions">
          <button type="button" className="icon-btn note-action" title="拷贝" aria-label="拷贝" onClick={() => onCopy(note)}><CopyIcon /></button>
          <button type="button" className="icon-btn note-action" title="编辑" aria-label="编辑" onClick={() => onEdit(note)}><EditIcon /></button>
          {confirming ? (
            <>
              <button type="button" className="text-btn danger" onClick={() => void onDelete(note)} disabled={deleting}>{deleting ? '删除中…' : '确认删除'}</button>
              <button type="button" className="icon-btn note-action" title="取消删除" aria-label="取消删除" onClick={() => onRequestDelete(null)} disabled={deleting}>×</button>
            </>
          ) : (
            <button type="button" className="icon-btn note-action danger" title="删除" aria-label="删除" onClick={() => onRequestDelete(note.id)}><DeleteIcon /></button>
          )}
        </div>
      </footer>
    </article>
  )
})

let reminderAudioCtx = null

function notifyDesktopReminder(label, time) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (Ctx) {
      if (!reminderAudioCtx) reminderAudioCtx = new Ctx()
      if (reminderAudioCtx.state === 'suspended') void reminderAudioCtx.resume()
      const start = reminderAudioCtx.currentTime
      ;[880, 1174.66].forEach((freq, index) => {
        const osc = reminderAudioCtx.createOscillator()
        const gain = reminderAudioCtx.createGain()
        const at = start + index * 0.2
        osc.type = 'sine'
        osc.frequency.value = freq
        gain.gain.setValueAtTime(0.0001, at)
        gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02)
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.38)
        osc.connect(gain)
        gain.connect(reminderAudioCtx.destination)
        osc.start(at)
        osc.stop(at + 0.4)
      })
    }
  } catch {
    /* audio cues are best-effort */
  }
  try {
    if (typeof window.Notification === 'function' && window.Notification.permission === 'granted') {
      new window.Notification('提醒', { body: label || new Date(time).toLocaleTimeString() })
    }
  } catch {
    /* notification surface unavailable */
  }
}

export default function App() {
  const [snapshot, setSnapshot] = useState(null)
  const [loading, setLoading] = useState(true)
  const [fatal, setFatal] = useState('')
  const [composer, setComposer] = useState('')
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(null)
  const [editText, setEditText] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const [theme, setTheme] = useState(() => readTheme())
  const [query, setQuery] = useState('')
  const [alarms, setAlarms] = useState([])
  const alarmState = useRef(readReminderState())
  const [activeTag, setActiveTag] = useState(null)
  const [hideReminders, setHideReminders] = useState(() => readHideReminders())
  const [notebookMenu, setNotebookMenu] = useState(false)
  const [notebookDialog, setNotebookDialog] = useState(null)
  const [notebookSaving, setNotebookSaving] = useState(false)
  const noticeTimer = useRef(null)
  const composerRef = useRef(null)
  const notebookMenuRef = useRef(null)

  const account = snapshot?.account || null
  const sync = snapshot?.sync || EMPTY_SYNC
  const pending = snapshot?.pending || 0
  const notes = snapshot?.notes || []
  const notebooks = snapshot?.notebooks || []
  const active = snapshot?.active || ''
  const notebook = snapshot?.notebook || { id: active, name: '我的笔记' }
  const tagEntries = useMemo(() => tagCounts(notes), [notes])
  const reminderCount = useMemo(
    () => notes.filter((note) => reminderAt(note.text) !== null).length,
    [notes],
  )
  const filteredNotes = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return notes.filter((note) => {
      if (activeTag && !tagsOf(note.text).includes(activeTag)) return false
      if (hideReminders && reminderAt(note.text) !== null) return false
      if (needle && !note.text.toLowerCase().includes(needle)) return false
      return true
    })
  }, [notes, activeTag, hideReminders, query])
  const groups = useMemo(() => groupNotes(filteredNotes), [filteredNotes])

  const toast = useCallback((text, kind = 'ok') => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    setNotice({ text, kind })
    noticeTimer.current = setTimeout(() => setNotice(null), 3400)
  }, [])

  const apply = useCallback((data) => {
    if (data && Array.isArray(data.notes)) setSnapshot(data)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const data = await invoke('load_notes')
      apply(data)
      setFatal('')
    } catch (error) {
      setFatal(String(error))
    } finally {
      setLoading(false)
    }
  }, [apply])

  useEffect(() => {
    void refresh()
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    }
  }, [refresh])

  useEffect(() => {
    let disposed = false
    let unlisten = null
    listen('notes-synced', () => {
      void refresh()
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    }).catch(() => {})
    return () => {
      disposed = true
      if (unlisten) unlisten()
    }
  }, [refresh])

  useEffect(() => {
    if (activeTag && !tagEntries.some(([tag]) => tag === activeTag)) setActiveTag(null)
  }, [activeTag, tagEntries])

  useEffect(() => {
    if (!settingsOpen) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setSettingsOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [settingsOpen])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem(THEME_KEY, theme)
    } catch {
      /* theme still applies for this session */
    }
  }, [theme])

  useEffect(() => {
    try {
      window.localStorage.setItem(HIDE_REMINDERS_KEY, hideReminders ? '1' : '0')
    } catch {
      /* the toggle still works for this session */
    }
  }, [hideReminders])

  useEffect(() => {
    const scan = () => {
      const now = Date.now()
      const state = alarmState.current
      let changed = false
      const due = []
      for (const note of notes) {
        const reminder = parseReminder(note.text)
        if (!reminder) continue
        const at = reminder.at
        const label = reminder.note
        const key = `${note.id}|${at}`
        const record = state[key] || {}
        if (record.dismissed) continue
        const fireAt = Math.max(at - 15 * 60 * 1000, record.snoozeUntil || 0)
        if (now < fireAt) continue
        if (!record.shown) {
          state[key] = { ...record, shown: now }
          changed = true
          notifyDesktopReminder(label, at)
        }
        due.push({ key, at, note: label, late: now - at > 60_000 })
      }
      if (changed) {
        try { window.localStorage.setItem('quick-memo.reminders.v1', JSON.stringify(state)) } catch {}
      }
      setAlarms(due)
    }
    scan()
    const timer = window.setInterval(scan, 20_000)
    return () => window.clearInterval(timer)
  }, [notes])

  useEffect(() => {
    if (!notebookMenu) return undefined
    const onDown = (event) => {
      if (!notebookMenuRef.current?.contains(event.target)) setNotebookMenu(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [notebookMenu])

  function formatDraft(mark) {
    const el = composerRef.current
    if (!el) return
    const start = el.selectionStart ?? composer.length
    const end = el.selectionEnd ?? composer.length
    const selected = composer.slice(start, end) || (mark === '**' ? '粗体文字' : '代码')
    const next = composer.slice(0, start) + mark + selected + mark + composer.slice(end)
    setComposer(next)
    requestAnimationFrame(() => {
      el.focus()
      const caretStart = start + mark.length
      el.setSelectionRange(caretStart, caretStart + selected.length)
    })
  }

  async function createNote() {
    const text = composer.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      const data = await invoke('create_note', { text })
      apply(data)
      setComposer('')
      composerRef.current?.focus()
      toast('已记下来')
    } catch (error) {
      toast(String(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  const startEdit = useCallback((note) => {
    setEditing(note)
    setEditText(note.text)
  }, [])

  async function saveEdit() {
    if (!editing || editSaving) return
    const text = editText.trim()
    if (!text) return
    setEditSaving(true)
    try {
      const data = await invoke('update_note', { id: editing.id, text })
      apply(data)
      setEditing(null)
      toast('已更新')
    } catch (error) {
      toast(String(error), 'error')
    } finally {
      setEditSaving(false)
    }
  }

  async function removeNote(note) {
    if (!note || busy === 'delete') return
    setBusy('delete')
    try {
      const data = await invoke('delete_note', { id: note.id })
      apply(data)
      setConfirmDeleteId(null)
      toast('已删除')
    } catch (error) {
      toast(String(error), 'error')
    } finally {
      setBusy('')
    }
  }

  const copyNote = useCallback(async (note) => {
    try {
      await copyText(note.text)
      toast('已拷贝')
    } catch {
      toast('拷贝失败', 'error')
    }
  }, [toast])
  const handleCopyNote = useCallback((note) => {
    void copyNote(note)
  }, [copyNote])

  async function syncNow() {
    if (!account || busy) return
    setBusy('sync')
    try {
      const data = await invoke('sync_now')
      apply(data.snapshot)
      toast(`同步完成：收到 ${data.fetched} 条，发送 ${data.pushed} 条`)
    } catch (error) {
      toast(String(error), 'error')
    } finally {
      setBusy('')
    }
  }

  function saveAlarmState() {
    try { window.localStorage.setItem('quick-memo.reminders.v1', JSON.stringify(alarmState.current)) } catch {}
  }

  function dismissAlarm(item) {
    alarmState.current[item.key] = { ...(alarmState.current[item.key] || {}), dismissed: Date.now() }
    saveAlarmState()
    setAlarms((items) => items.filter((entry) => entry.key !== item.key))
  }

  function dismissAllAlarms() {
    const now = Date.now()
    for (const item of alarms) alarmState.current[item.key] = { ...(alarmState.current[item.key] || {}), dismissed: now }
    saveAlarmState()
    setAlarms([])
  }

  function snoozeAlarm(item) {
    alarmState.current[item.key] = { ...(alarmState.current[item.key] || {}), snoozeUntil: Date.now() + 10 * 60 * 1000 }
    saveAlarmState()
    setAlarms((items) => items.filter((entry) => entry.key !== item.key))
  }

  async function switchNotebook(book) {
    if (book.id === active || busy) return
    setBusy('notebook')
    try {
      const data = await invoke('set_active_notebook', { id: book.id })
      apply(data)
      setActiveTag(null)
      setComposer('')
      setEditing(null)
      setNotebookMenu(false)
    } catch (error) {
      toast(String(error), 'error')
    } finally {
      setBusy('')
    }
  }

  function openCreateNotebook() {
    setNotebookMenu(false)
    setNotebookDialog({ mode: 'create', name: `笔记本 ${notebooks.length + 1}`, error: '' })
  }

  function openRenameNotebook(book = notebook) {
    setNotebookMenu(false)
    setNotebookDialog({ mode: 'rename', id: book.id, name: book.name, error: '' })
  }

  async function submitNotebookName() {
    if (!notebookDialog || notebookSaving) return
    const name = notebookDialog.name.trim()
    if (!name) {
      setNotebookDialog((current) => ({ ...current, error: '笔记本名称不能为空' }))
      return
    }
    setNotebookSaving(true)
    try {
      const data = notebookDialog.mode === 'create'
        ? await invoke('create_notebook', { name })
        : await invoke('rename_notebook', { id: notebookDialog.id, name })
      apply(data)
      setNotebookDialog(null)
      setNotebookMenu(false)
      setActiveTag(null)
      setComposer('')
      toast(notebookDialog.mode === 'create' ? '已新建笔记本' : '已重命名')
    } catch (error) {
      setNotebookDialog((current) => ({ ...current, error: String(error) }))
    } finally {
      setNotebookSaving(false)
    }
  }

  // The macOS WebView drops native confirmation dialogs, so deleting a
  // notebook asks inside the app instead of relying on a browser dialog.
  function requestDeleteNotebook(book) {
    setNotebookMenu(false)
    setNotebookDialog({ mode: 'delete', id: book.id, name: book.name, error: '' })
  }

  async function confirmDeleteNotebook() {
    if (!notebookDialog || notebookDialog.mode !== 'delete' || notebookSaving) return
    if (notebooks.length <= 1) {
      setNotebookDialog((current) => (current ? { ...current, error: '至少保留一个笔记本' } : current))
      return
    }
    setNotebookSaving(true)
    try {
      const data = await invoke('delete_notebook', { id: notebookDialog.id })
      apply(data)
      setNotebookDialog(null)
      setActiveTag(null)
      setComposer('')
      setEditing(null)
      toast('已删除笔记本')
    } catch (error) {
      setNotebookDialog((current) => (current ? { ...current, error: String(error) } : current))
    } finally {
      setNotebookSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="app center">
        <div className="loading">正在打开 Quick Memo…</div>
      </div>
    )
  }

  return (
    <div className="app">
      <header className="head">
        <div className="heading">
          <h1>随手记 <span className="app-version" title="Quick Memo Desktop 版本">v{APP_VERSION}</span></h1>
          <p>记下此刻的想法，让笔记跟着邮箱走。</p>
        </div>
        <div className="head-actions">
          <select className="theme-select" value={theme} title="主题" aria-label="主题" onChange={(event) => setTheme(event.target.value)}>
            <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
          </select>
          <button type="button" className={`status ${sync.lastError ? 'error' : account ? 'ok' : 'local'}`} title={sync.lastError || (account ? `${account.email} · ${account.folder}` : '仅保存在本机')} onClick={() => setSettingsOpen(true)}>
            <span className="dot" />{sync.lastError ? '同步失败' : busy === 'sync' ? '同步中…' : account ? (pending > 0 ? `${pending} 条待同步` : '已同步') : '仅本机'}
          </button>
          <button type="button" className="icon-btn" title="立即同步" aria-label="立即同步" onClick={() => void syncNow()} disabled={!account || Boolean(busy)}><RefreshIcon /></button>
          <button type="button" className="icon-btn" title={`关于 · v${APP_VERSION}`} aria-label="关于" onClick={() => setAboutOpen(true)}><InfoIcon /></button>
          <button type="button" className="icon-btn" title="设置" aria-label="设置" onClick={() => setSettingsOpen(true)}><GearIcon /></button>
        </div>
      </header>

      <nav className="tabs" aria-label="笔记本">
        <div className="tabs-scroll">
          {notebooks.map((book) => (
            <button type="button" key={book.id} className={`tab ${book.id === active ? 'active' : ''}`} title={book.lastError || (book.configured ? `${book.name} · 已连接邮箱` : `${book.name} · 仅本机`)} onClick={() => void switchNotebook(book)} onDoubleClick={() => openRenameNotebook(book)} disabled={Boolean(busy)}>
              <span className="tab-name">{book.name}</span>
              {book.lastError ? <span className="tab-dot error" title={book.lastError} /> : book.pending > 0 ? <span className="tab-count">{book.pending}</span> : null}
            </button>
          ))}
        </div>
        <button type="button" className="tab-add" title="新建笔记本" aria-label="新建笔记本" onClick={openCreateNotebook} disabled={notebooks.length >= 20 || Boolean(busy)}>+</button>
        <div className="tab-tools" ref={notebookMenuRef}>
          <button type="button" className="icon-btn tab-more" title="管理当前笔记本" aria-label="管理当前笔记本" onClick={() => setNotebookMenu((open) => !open)} disabled={Boolean(busy)}>⋯</button>
          {notebookMenu ? <div className="tab-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => openRenameNotebook(notebook)}>重命名</button>
            <button type="button" role="menuitem" className="danger-text" onClick={() => requestDeleteNotebook(notebook)} disabled={notebooks.length <= 1}>删除笔记本</button>
          </div> : null}
        </div>
      </nav>

      {fatal ? <div className="banner error">{fatal}</div> : null}
      {sync.lastError ? <div className="banner error">上次同步失败：{sync.lastError}</div> : null}
      {!account ? (
        <div className="banner local-banner">
          <div>
            <strong>只保存在这台电脑</strong>
            <span>连接邮箱后，笔记会同步到你邮箱里的文件夹，并在多台设备间保持一致。一个邮箱只能绑定一个笔记本。</span>
          </div>
          <button type="button" className="small-btn" onClick={() => setSettingsOpen(true)}>
            连接邮箱
          </button>
        </div>
      ) : null}

      {alarms.length > 0 ? (
        <div className="banner alarm-banner" role="alert">
          <span className="alarm-icon"><BellIcon /></span>
          <div className="alarm-list">
            {alarms.map((item) => (
              <div className="alarm-item" key={item.key}>
                <div className="alarm-copy">
                  <strong>{item.note || '提醒'}</strong>
                  <span>{item.late ? '已过期' : '即将开始'} · {new Date(item.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div className="alarm-actions">
                  <button type="button" className="text-btn" onClick={() => snoozeAlarm(item)}>推迟 10 分钟</button>
                  <button type="button" className="text-btn" onClick={() => dismissAlarm(item)}>知道了</button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="small-btn alarm-clear" onClick={dismissAllAlarms}>全部清除</button>
        </div>
      ) : null}

      <main className="main">
        <section className="composer">
          <textarea ref={composerRef} value={composer} rows={Math.min(8, Math.max(3, composer.split('\n').length))} placeholder="此刻想到什么？用 #标签 分类。" aria-label="新笔记" spellCheck={false}
            onChange={(event) => setComposer(event.target.value)}
            onKeyDown={(event) => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void createNote() } }} />
          <div className="composer-bar">
            <div className="composer-tools">
              <button type="button" className="icon-btn tool-button" title="加粗" aria-label="加粗" onClick={() => formatDraft('**')}><strong>B</strong></button>
              <button type="button" className="icon-btn tool-button" title="代码" aria-label="代码" onClick={() => formatDraft('`')}><code>&lt;/&gt;</code></button>
              <span className="hint">#标签 · Markdown · ⌘/Ctrl + Enter 保存</span>
            </div>
            <button type="button" className="primary" onClick={() => void createNote()} disabled={saving || !composer.trim()}>{saving ? '保存中…' : <><span className="plus">＋</span> 记下来</>}</button>
          </div>
        </section>

        <div className="toolbar">
          <div className="search-box">
            <SearchIcon />
            <input type="search" value={query} placeholder="搜索笔记或 #标签" aria-label="搜索笔记或 #标签" onChange={(event) => setQuery(event.target.value)} />
            {query ? <button type="button" className="search-clear" aria-label="清除搜索" onClick={() => setQuery('')}>×</button> : null}
          </div>
          <div className="tag-bar" aria-label="标签筛选">
            <button type="button" className={`tag ${!activeTag ? 'active' : ''}`} onClick={() => setActiveTag(null)}>全部 <span className="tag-count">{notes.length}</span></button>
            {tagEntries.map(([tag, count]) => <button type="button" key={tag} className={`tag ${activeTag === tag ? 'active' : ''}`} onClick={() => setActiveTag(tag)}>#{tag} <span className="tag-count">{count}</span></button>)}
            {tagEntries.length === 0 ? <span className="tag-hint">写 #标签 就能在这里筛选</span> : null}
          </div>
        </div>

        <div className="list-head">
          <span>{activeTag ? `#${activeTag} · ` : ''}{filteredNotes.length} 条笔记{hideReminders && filteredNotes.length !== notes.length && !activeTag ? `（已隐藏 ${notes.length - filteredNotes.length} 条提醒）` : ''}</span>
          <div className="list-head-right">
            <span>{pending > 0 ? `${pending} 条待同步` : account ? '已同步' : ''}</span>
            {reminderCount > 0 ? <button type="button" role="switch" className="switch" aria-checked={!hideReminders} aria-label={hideReminders ? '显示提醒记录' : '隐藏提醒记录'} title={hideReminders ? '显示提醒记录' : '隐藏提醒记录'} data-on={hideReminders ? 'false' : 'true'} onClick={() => setHideReminders((value) => !value)}><span className="switch-track"><span className="switch-knob" /></span><span className="switch-label">提醒 <span className="switch-count">{reminderCount}</span></span></button> : null}
          </div>
        </div>

        {notes.length === 0 ? <section className="empty"><div className="empty-icon">✎</div><h2>还没有笔记</h2><p>写下一句话，剩下的可以慢一点。</p></section>
          : filteredNotes.length === 0 ? <section className="empty"><div className="empty-icon">⌕</div><h2>没有找到匹配的记录</h2><button type="button" className="small-btn" onClick={() => { setQuery(''); setActiveTag(null); setHideReminders(false) }}>重置筛选</button></section>
          : <section className="timeline">
            {groups.map((group) => <div className="day-group" key={group.key}>
              <div className="day-heading"><strong>{dayLabel(group.at)}</strong><span className="day-rule"/><span className="day-count">{group.notes.length}</span></div>
              <div className="notes">{group.notes.map((note) => <NoteCard key={note.id} note={note} onEdit={startEdit} onDelete={removeNote} onRequestDelete={setConfirmDeleteId} confirmDeleteId={confirmDeleteId} deletingId={busy === 'delete' ? confirmDeleteId : null} onTag={setActiveTag} onCopy={handleCopyNote} themeName={theme} />)}</div>
            </div>)}
          </section>}
      </main>

      {notice ? <div className={`toast ${notice.kind}`}>{notice.text}</div> : null}

      {editing ? (
        <div className="modal" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !editSaving) setEditing(null)
        }}>
          <div className="dialog edit-dialog" role="dialog" aria-modal="true" aria-label="编辑笔记">
            <div className="dialog-head">
              <h2>编辑笔记</h2>
              <button type="button" className="icon-btn" onClick={() => setEditing(null)} disabled={editSaving}>×</button>
            </div>
            <textarea
              className="edit-area"
              value={editText}
              rows={Math.min(18, Math.max(6, editText.split('\n').length))}
              autoFocus
              spellCheck={false}
              onChange={(event) => setEditText(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  void saveEdit()
                }
              }}
            />
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setEditing(null)} disabled={editSaving}>取消</button>
              <button type="button" className="primary" onClick={() => void saveEdit()} disabled={editSaving || !editText.trim()}>
                {editSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {aboutOpen ? (
        <div className="modal" onMouseDown={(event) => { if (event.target === event.currentTarget) setAboutOpen(false) }}>
          <div className="dialog small-dialog" role="dialog" aria-modal="true" aria-label="关于 Quick Memo">
            <div className="dialog-head"><div><h2>关于 Quick Memo</h2><p className="dialog-sub">本地优先 · 邮箱同步 · Mermaid / SVG</p></div><button type="button" className="icon-btn" onClick={() => setAboutOpen(false)}>×</button></div>
            <div className="about-version">Quick Memo Desktop {APP_VERSION}</div>
            <a className="about-link" href="https://github.com/liusaipu/dsh-quicknotes/releases" target="_blank" rel="noreferrer">GitHub 发布页</a>
          </div>
        </div>
      ) : null}

      {settingsOpen ? (
        <SettingsDialog
          notebook={notebook}
          account={account}
          sync={sync}
          pending={pending}
          busy={busy}
          onClose={() => setSettingsOpen(false)}
          onSaved={(data, message = '邮箱已连接') => {
            apply(data)
            setSettingsOpen(false)
            toast(message)
          }}
          onSync={syncNow}
          onToast={toast}
        />
      ) : null}

      {notebookDialog ? (
        <div className="modal" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !notebookSaving) setNotebookDialog(null)
        }}>
          {notebookDialog.mode === 'delete' ? (
            <div className="dialog small-dialog" role="dialog" aria-modal="true" aria-label="删除笔记本">
              <div className="dialog-head">
                <div>
                  <h2>删除「{notebookDialog.name}」？</h2>
                  <p className="dialog-sub">本机上的笔记和这个笔记本的邮箱配置会被移除；邮箱里的同步邮件不会删除。</p>
                </div>
                <button type="button" className="icon-btn" aria-label="取消删除" onClick={() => setNotebookDialog(null)} disabled={notebookSaving}>×</button>
              </div>
              {notebookDialog.error ? <div className="form-error">{notebookDialog.error}</div> : null}
              <div className="dialog-actions">
                <button type="button" className="ghost" onClick={() => setNotebookDialog(null)} disabled={notebookSaving}>取消</button>
                <button type="button" className="primary danger" onClick={() => void confirmDeleteNotebook()} disabled={notebookSaving}>
                  {notebookSaving ? '删除中…' : '确认删除'}
                </button>
              </div>
            </div>
          ) : (
          <form
            className="dialog small-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={notebookDialog.mode === 'create' ? '新建笔记本' : '重命名笔记本'}
            onSubmit={(event) => {
              event.preventDefault()
              void submitNotebookName()
            }}
          >
            <div className="dialog-head">
              <div>
                <h2>{notebookDialog.mode === 'create' ? '新建笔记本' : '重命名笔记本'}</h2>
                <p className="dialog-sub">笔记本只在本机管理，名称不会上传到邮箱。</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setNotebookDialog(null)} disabled={notebookSaving}>×</button>
            </div>
            <label className="form-label">
              <span>名称</span>
              <input
                value={notebookDialog.name}
                maxLength={32}
                autoFocus
                onChange={(event) => setNotebookDialog((current) => ({ ...current, name: event.target.value }))}
              />
            </label>
            {notebookDialog.error ? <div className="form-error">{notebookDialog.error}</div> : null}
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => setNotebookDialog(null)} disabled={notebookSaving}>取消</button>
              <button type="submit" className="primary" disabled={notebookSaving || !notebookDialog.name.trim()}>
                {notebookSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
          )}
        </div>
      ) : null}
    </div>
  )
}

function SettingsDialog({ notebook, account, sync, pending, busy, onClose, onSaved, onSync, onToast }) {
  const [showForm, setShowForm] = useState(!account)
  const [form, setForm] = useState({
    email: account?.email || '',
    password: '',
    host: account?.host || '',
    port: String(account?.port || 993),
    folder: account?.folder || 'DSH Notes',
  })
  const [hostTouched, setHostTouched] = useState(Boolean(account?.host))
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const [disconnectConfirm, setDisconnectConfirm] = useState(false)
  const [syncing, setSyncing] = useState(false)

  function update(key, value) {
    setForm((current) => ({ ...current, [key]: value }))
    if (key === 'host') setHostTouched(true)
  }

  function updateEmail(value) {
    setForm((current) => ({
      ...current,
      email: value,
      host: hostTouched ? current.host : guessHost(value),
    }))
  }

  async function save(event) {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setFormError('')
    try {
      const data = await invoke('save_account', {
        input: {
          email: form.email.trim(),
          password: form.password,
          host: form.host.trim() || guessHost(form.email),
          port: Number(form.port) || 993,
          folder: form.folder.trim() || 'DSH Notes',
        },
      })
      onSaved(data, '邮箱已连接')
    } catch (error) {
      setFormError(String(error))
    } finally {
      setSubmitting(false)
    }
  }

  async function disconnect() {
    try {
      const data = await invoke('disconnect_account')
      onSaved(data, '已断开邮箱')
      setShowForm(true)
      setForm((current) => ({ ...current, password: '' }))
    } catch (error) {
      onToast(String(error), 'error')
    }
  }

  async function syncHere() {
    setSyncing(true)
    try {
      await onSync()
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="modal" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !submitting) onClose()
    }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="邮箱设置" onKeyDown={(event) => {
        // Parent closes on document Escape; block it while a submit is in flight.
        if (event.key === 'Escape' && submitting) event.stopPropagation()
      }}>
        <div className="dialog-head">
          <div>
            <h2>邮箱同步</h2>
            <p className="dialog-sub">当前笔记本：{notebook.name}。每条笔记修订会写成一封邮件，放进你自己邮箱的同步文件夹。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={submitting}>×</button>
        </div>

        {account && !showForm ? (
          <div className="account-card">
            <div className="account-row">
              <span className="account-icon">@</span>
              <div>
                <div className="account-email">{account.email}</div>
                <div className="meta">已连接 · {account.folder}</div>
              </div>
            </div>
            <dl className="kv">
              <dt>服务器</dt><dd>{account.host}:{account.port || 993}</dd>
              <dt>上次同步</dt><dd>{relativeTime(sync.lastSyncAt)}</dd>
              <dt>待同步</dt><dd>{pending}</dd>
            </dl>
            {sync.lastError ? <div className="form-error">{sync.lastError}</div> : null}
            <div className="dialog-actions">
              <button type="button" className="ghost" onClick={() => {
                setShowForm(true)
                setForm((current) => ({ ...current, password: '' }))
              }}>更换邮箱</button>
              {disconnectConfirm ? (
                <button type="button" className="danger" onClick={() => void disconnect()}>确认断开</button>
              ) : (
                <button type="button" className="ghost danger-text" onClick={() => setDisconnectConfirm(true)}>断开</button>
              )}
              <button type="button" className="primary" onClick={() => void syncHere()} disabled={syncing || Boolean(busy)}>
                {syncing || busy === 'sync' ? '同步中…' : '立即同步'}
              </button>
            </div>
          </div>
        ) : (
          <form className="form" onSubmit={save}>
            <label>
              <span>邮箱地址</span>
              <input
                type="email"
                value={form.email}
                autoComplete="username"
                spellCheck={false}
                placeholder="you@example.com"
                onChange={(event) => updateEmail(event.target.value)}
              />
            </label>
            <label>
              <span>应用专用密码 / 授权码</span>
              <input
                type="password"
                value={form.password}
                autoComplete="current-password"
                placeholder="不会显示在界面上"
                onChange={(event) => update('password', event.target.value)}
              />
            </label>
            <div className="grid">
              <label>
                <span>IMAP 服务器</span>
                <input
                  type="text"
                  value={form.host}
                  spellCheck={false}
                  placeholder="留空自动识别"
                  onChange={(event) => update('host', event.target.value)}
                />
              </label>
              <label>
                <span>端口</span>
                <input
                  type="number"
                  value={form.port}
                  min="1"
                  max="65535"
                  onChange={(event) => update('port', event.target.value)}
                />
              </label>
            </div>
            <label>
              <span>同步文件夹</span>
              <input
                type="text"
                value={form.folder}
                spellCheck={false}
                onChange={(event) => update('folder', event.target.value)}
              />
            </label>
            <p className="help">
              密码保存在 macOS 钥匙串 / Windows 凭据管理器，不写进笔记文件。QQ、163、Gmail、iCloud 请使用应用专用密码。一个邮箱只能绑定一个笔记本。
            </p>
            {formError ? <div className="form-error">{formError}</div> : null}
            <div className="dialog-actions">
              {account ? <button type="button" className="ghost" onClick={() => setShowForm(false)} disabled={submitting}>取消</button> : null}
              <button type="submit" className="primary" disabled={submitting || !form.email.trim() || !form.password}>
                {submitting ? '连接并验证中…' : '连接并验证'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
