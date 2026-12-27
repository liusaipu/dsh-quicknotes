import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { buildNoteMessage, parseMemoMessage } from '../lib/mime.js'

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

test('parses shared .eml fixtures consistently', async () => {
  const plain = parseMemoMessage(await fixture('note-plain.eml'))
  assert.equal(plain.kind, 'note')
  assert.equal(plain.id, 'fixture-note-1')
  assert.equal(plain.text, '第一条跨端共享测试 #共享\n第二行')
  assert.equal(plain.updatedAt, 1766000001000)
  assert.equal(plain.revBy, 'device-alpha')

  const image = parseMemoMessage(await fixture('note-with-image.eml'))
  assert.equal(image.id, 'fixture-note-2')
  assert.equal(image.images.length, 1)
  assert.equal(image.images[0].id, 'imgfixture01')
  assert.equal(image.images[0].mime, 'image/png')

  const tomb = parseMemoMessage(await fixture('note-tombstone.eml'))
  assert.equal(tomb.deleted, true)
  assert.equal(tomb.id, 'fixture-note-3')

  const verify = parseMemoMessage(await fixture('verify.eml'))
  assert.equal(verify.kind, 'verify')
  assert.equal(verify.code, 'deadbeefcafebabe')

  assert.equal(parseMemoMessage(await fixture('foreign.eml')), null, 'foreign mail is ignored')
})

test('round-trips unicode notes and decodes UTF-8 quoted-printable bodies', async () => {
  const text = '中文标题与 emoji 😀\n'.repeat(100)
  const raw = buildNoteMessage({
    note: { id: 'qp-roundtrip-1', text, createdAt: 100, updatedAt: 200, revBy: 'dev1' },
    email: 'u@example.com',
  })
  assert.equal(parseMemoMessage(raw).text, text)

  const qpText = '中文标签'
  const jsonPayload = Buffer.from(JSON.stringify({ v: 1, kind: 'note', id: 'qp-1', text: qpText, createdAt: 1, updatedAt: 2, revBy: 'qpdev' }), 'utf8')
  const qpBody = [...jsonPayload.toString('utf8')].map((c) => {
    const code = c.charCodeAt(0)
    return code >= 32 && code <= 126 && c !== '=' ? c : [...Buffer.from(c)].map((b) => `=${b.toString(16).toUpperCase()}`).join('')
  }).join('')
  const qpRaw = `From: a@b\r\nX-DSH-Memo: 1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qpBody}\r\n`
  assert.equal(parseMemoMessage(qpRaw).text, qpText)
})
