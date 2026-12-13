import { marked } from '/node_modules/marked/lib/marked.esm.js'
import DOMPurify from '/node_modules/dompurify/dist/purify.es.mjs'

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


export { markdownToHtml, sanitizeMarkdownHtml, decodeBase64, sanitizeMermaidSvg }
export function nextMermaidId() { mermaidRenderId += 1; return 'harness-mermaid-' + mermaidRenderId }
