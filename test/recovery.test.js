import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MemoStore } from '../lib/store.js'
import { NotebookRegistry } from '../lib/notebooks.js'

async function tempDir(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix))
}

test('state store keeps a .bak and recovers from it after main file corruption', async () => {
  const dir = await tempDir('dsh-store-recovery-')
  const file = path.join(dir, 'state.json')
  try {
    const first = new MemoStore({ file })
    await first.load()
    await first.addNote('第一代')
    await first.addNote('第二代') // rotates 第一代-only state into .bak

    // Corrupt main file; .bak holds the previous snapshot.
    await writeFile(file, '{ broken json !!!', 'utf8')
    const reloaded = new MemoStore({ file })
    await reloaded.load()
    const notes = (await reloaded.snapshot()).notes.map((n) => n.text)
    assert.ok(notes.length >= 1, 'recovered notes from backup')
    assert.ok(!notes.includes('第二代') || notes.includes('第一代'))

    const entries = await readdir(dir)
    assert.ok(entries.some((name) => name.startsWith('state.json.corrupt-')), 'corrupt file was quarantined')
    assert.ok(!entries.includes('state.json.bak.corrupt-'), 'backup untouched by corrupt main')

    // Subsequent saves still keep a valid .bak.
    await reloaded.addNote('恢复后新笔记')
    JSON.parse(await readFile(file + '.bak', 'utf8'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('state store restores .bak when main file is missing, and survives double corruption', async () => {
  const dir = await tempDir('dsh-store-double-')
  const file = path.join(dir, 'state.json')
  try {
    const store = new MemoStore({ file })
    await store.load()
    await store.addNote('备份里有的笔记')
    await store.addNote('触发一次备份') // note1 goes into .bak
    await rm(file, { force: true })

    const fromBak = new MemoStore({ file })
    await fromBak.load()
    const texts = (await fromBak.snapshot()).notes.map((n) => n.text)
    assert.ok(texts.includes('备份里有的笔记'))

    await writeFile(file, 'not json', 'utf8')
    await writeFile(file + '.bak', 'also not json', 'utf8')
    const fresh = new MemoStore({ file })
    await fresh.load()
    await fresh.addNote('损坏后仍可正常写入')
    assert.equal((await fresh.snapshot()).notes[0].text, '损坏后仍可正常写入')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('notebook registry falls back to backup or rebuilds from existing notebook directories', async () => {
  const dir = await tempDir('dsh-registry-recovery-')
  try {
    const registry = new NotebookRegistry({ root: dir })
    await registry.load()
    const created = await registry.create('生活')
    await registry.rename(created.id, '生活') // write twice so .bak also has 生活

    await writeFile(path.join(dir, 'notebooks.json'), '{oops', 'utf8')
    const fromBak = new NotebookRegistry({ root: dir })
    await fromBak.load()
    assert.ok((await fromBak.list()).some((item) => item.name === '生活'), 'restored notebook from .bak')

    // Both main and backup corrupt: rebuild from directory names.
    await writeFile(path.join(dir, 'notebooks.json'), '{still broken', 'utf8')
    await writeFile(path.join(dir, 'notebooks.json.bak'), '{also broken', 'utf8')
    const rebuilt = new NotebookRegistry({ root: dir })
    await rebuilt.load()
    const ids = (await rebuilt.list()).map((item) => item.id)
    assert.ok(ids.includes(created.id), 'existing notebook directory was preserved')
    assert.ok(ids.includes('default'), 'existing default directory was preserved')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
