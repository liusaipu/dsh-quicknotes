import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

// The desktop app renders Markdown/HTML in a DOM, so the regression tests for
// SVG and Mermaid diagrams have to run against a real DOM too. jsdom is a dev
// dependency; marked and dompurify come from the desktop workspace.
async function loadRenderer() {
  let JSDOM
  let marked
  let DOMPurify
  try {
    ;({ JSDOM } = require('jsdom'))
    const purify = require('dompurify')
    DOMPurify = typeof purify === 'function' ? purify : purify.default
    const markedMod = await import('marked')
    marked = markedMod.marked || markedMod.default
  } catch {
    return null
  }

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://localhost/' })
  const { window } = dom
  const source = await readFile(new URL('../desktop/src/App.jsx', import.meta.url), 'utf8')
  const tagLine = source.match(/^const TAG_RE = .*$/m)
  assert.ok(tagLine, 'TAG_RE is defined in App.jsx')
  const start = source.indexOf('function tagsOf')
  const end = source.indexOf('function MarkdownBody')
  assert.ok(start > 0 && end > start, 'render helpers exist in App.jsx')
  const code = source.slice(start, end)
  const context = new Function(
    'marked',
    'DOMPurify',
    'document',
    'TextEncoder',
    'TextDecoder',
    'btoa',
    'atob',
    'TAG_RE',
    `${code}\nreturn { tagsOf, markdownToHtml, sanitizeMarkdownHtml, decodeBase64 }`,
  )
  const api = context(
    marked,
    DOMPurify(window),
    window.document,
    TextEncoder,
    TextDecoder,
    (value) => Buffer.from(value, 'binary').toString('base64'),
    (value) => Buffer.from(value, 'base64').toString('binary'),
    /#([\p{L}\p{N}_-]{1,32})/gu,
  )
  return { api, window }
}

const renderer = await loadRenderer()
const skip = renderer ? false : 'jsdom, marked or dompurify are not installed'

function placeholders(html) {
  const host = renderer.window.document.createElement('div')
  host.innerHTML = html
  return {
    host,
    svg: [...host.querySelectorAll('[data-svg]')],
    mermaid: [...host.querySelectorAll('[data-mermaid]')],
  }
}

test('renders an inline SVG note into a sanitized, non-empty block', { skip }, () => {
  const note = [
    '显示svg图',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 180" role="img" aria-labelledby="title desc">',
    '  <title id="title">SVG 显示测试</title>',
    '  <rect x="8" y="8" width="424" height="164" rx="20" fill="#f0fdf4"/>',
    '  <circle cx="82" cy="90" r="38" fill="#22c55e"/>',
    '  <text x="145" y="82" font-size="25">SVG 正常显示</text>',
    '</svg>',
  ].join('\n')

  const { svg } = placeholders(renderer.api.markdownToHtml(note))
  assert.equal(svg.length, 1, 'inline SVG becomes one placeholder')

  const raw = renderer.api.decodeBase64(svg[0].getAttribute('data-svg'))
  const clean = renderer.api.sanitizeMarkdownHtml(raw)
  assert.match(clean, /<svg[\s>]/, 'sanitized SVG keeps its root element')
  assert.match(clean, /<rect[\s>]/, 'shapes survive sanitizing')
  assert.match(clean, /<circle[\s>]/, 'circles survive sanitizing')
  assert.match(clean, /SVG 正常显示/, 'Chinese labels survive sanitizing')
})

test('renders a mermaid fence into a decodable placeholder', { skip }, () => {
  const code = 'sequenceDiagram\n    actor U as 用户\n    U->>U: 打开登录页'
  const { mermaid } = placeholders(renderer.api.markdownToHtml('```mermaid\n' + code + '\n```'))
  assert.equal(mermaid.length, 1, 'mermaid fence becomes one placeholder')
  assert.equal(renderer.api.decodeBase64(mermaid[0].getAttribute('data-mermaid')).trimEnd(), code)
})

test('renders an svg code fence and keeps a plain fence as code', { skip }, () => {
  const svgFence = renderer.api.markdownToHtml(
    '```svg\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>\n```',
  )
  assert.equal(placeholders(svgFence).svg.length, 1, 'svg fence becomes a diagram')

  const jsFence = renderer.api.markdownToHtml('```js\nconst #tag = 1\n```')
  const parsed = placeholders(jsFence)
  assert.equal(parsed.svg.length + parsed.mermaid.length, 0, 'other fences stay as code')
  assert.match(jsFence, /<pre/, 'plain fence renders as preformatted code')
})

test('tag scanning ignores svg bodies, code fences and inline code', { skip }, () => {
  const { tagsOf } = renderer.api
  assert.deepEqual(tagsOf('#真实 <svg><text>#不是标签</text></svg>'), ['真实'])
  assert.deepEqual(tagsOf('```\n#代码里的\n```'), [])
  assert.deepEqual(tagsOf('`#行内代码` #外面的'), ['外面的'])
})

// The DSH plugin draws SVG in the page with its own allow-list sanitizer, so it
// needs the same kind of regression coverage as the desktop renderer.
async function loadPluginSanitizer() {
  if (!renderer) return null
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const consts = source.slice(source.indexOf('const SVG_LIMIT'), source.indexOf('const SVG_LABEL_TAGS'))
  const start = source.indexOf('function splitBySvg')
  const end = source.indexOf('let mermaidSerial')
  assert.ok(start > 0 && end > start, 'plugin SVG helpers exist in client.js')
  const block = source.slice(start, end)
  return new Function(
    'window',
    `${consts}\n${block}\nreturn { sanitizeSvg, splitBySvg }`,
  )(renderer.window)
}

const plugin = await loadPluginSanitizer()

test('plugin sanitizer keeps shapes, labels and titles', { skip: skip || (plugin ? false : 'plugin helpers unavailable') }, () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 180" role="img">',
    '  <title>SVG 显示测试</title>',
    '  <rect x="8" y="8" width="424" height="164" rx="20" fill="#f0fdf4"/>',
    '  <circle cx="82" cy="90" r="38" fill="#22c55e"/>',
    '  <text x="145" y="82" font-size="25">SVG 正常显示</text>',
    '</svg>',
  ].join('\n')
  const clean = plugin.sanitizeSvg(svg)
  assert.match(clean, /<svg[\s>]/, 'root svg survives')
  assert.match(clean, /<rect[\s>]/, 'rect survives')
  assert.match(clean, /<circle[\s>]/, 'circle survives')
  assert.match(clean, /SVG 正常显示/, 'Chinese label survives')
  assert.match(clean, /<title>/, 'title survives')
})

test('plugin sanitizer drops scripts and event handlers', { skip: skip || (plugin ? false : 'plugin helpers unavailable') }, () => {
  const dirty = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="5" height="5" onclick="alert(2)"/></svg>'
  const clean = plugin.sanitizeSvg(dirty)
  assert.ok(!/onload|onclick|<script/i.test(clean), `unsafe markup must be removed: ${clean}`)
  assert.match(clean, /<rect/, 'safe shapes are kept')
})

test('plugin splits inline svg out of surrounding text', { skip: skip || (plugin ? false : 'plugin helpers unavailable') }, () => {
  const parts = plugin.splitBySvg('前文 <svg><rect/></svg> 后文')
  assert.deepEqual(parts.map((part) => part.type), ['text', 'svg', 'text'])
})

test('desktop never relies on window.confirm', async () => {
  // The macOS WebView silently drops confirm(), which made "delete notebook"
  // a no-op. Destructive actions must ask inside the app instead.
  const source = await readFile(new URL('../desktop/src/App.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /window\.confirm/, 'use an in-app confirmation dialog')
})

test('diagram blocks keep a light canvas when the app is dark', async () => {
  const desktopCss = await readFile(new URL('../desktop/src/styles.css', import.meta.url), 'utf8')
  const desktopBlocks = desktopCss.match(/\.qm-mermaid,\.qm-svg-block \{[^}]*\}/)
  assert.ok(desktopBlocks, 'desktop diagram block rule exists')
  assert.match(desktopBlocks[0], /background: #fff/, 'desktop diagram canvas stays white')
  assert.match(desktopBlocks[0], /color-scheme: light/, 'desktop diagram canvas is light')

  const plugin = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  for (const selector of ['.qm-md-mermaid', '.qm-md-svg', '.qm-md-svgblock']) {
    const rule = plugin.match(new RegExp(selector.replace('.', '\\.') + '\\{[^}]*background:#fff[^}]*\\}'))
    assert.ok(rule, `plugin rule for ${selector} exists`)
    assert.match(rule[0], /background:#fff/, `${selector} keeps a white canvas`)
  }
  const pluginBlock = plugin.match(/\.qm-md-svgblock\{[^}]*\}/)
  assert.match(pluginBlock[0], /width:100%/, 'plugin svg block fills the available width')
  const pluginBlockSvg = plugin.match(/\.qm-md-svgblock svg\{[^}]*\}/)
  assert.match(pluginBlockSvg[0], /width:100%/, 'plugin svg scales to its block')
})

test('mermaid always renders with the light theme', async () => {
  for (const file of ['../desktop/src/App.jsx', '../client.js']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(
      source,
      /theme: themeName === 'dark' \? 'dark' : 'default'/,
      `${file} must not switch Mermaid to the dark theme`,
    )
    assert.match(source, /theme: 'default'/, `${file} renders Mermaid with the light theme`)
  }
})
