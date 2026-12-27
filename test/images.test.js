import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ImageStore } from '../lib/images.js'

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 1)])
const JPG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 2)])

test('saving the same image id in a new format removes stale format files', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-images-fmt-'))
  try {
    const store = new ImageStore({ dir })
    await store.saveBuffer({ id: 'abcd1234efgh', mime: 'image/png', buffer: PNG_BYTES })
    await store.saveBuffer({ id: 'abcd1234efgh', mime: 'image/jpeg', buffer: JPG_BYTES })
    const files = await readdir(dir)
    assert.deepEqual(files, ['abcd1234efgh.jpg'])
    const found = await store.read('abcd1234efgh')
    assert.equal(found.mime, 'image/jpeg')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pruneUnreferenced only deletes old files not referenced by any note', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-images-gc-'))
  try {
    const store = new ImageStore({ dir })
    await store.saveBuffer({ id: 'keepref1aaaa', mime: 'image/png', buffer: PNG_BYTES })
    await store.saveBuffer({ id: 'oldorphan1aa', mime: 'image/png', buffer: PNG_BYTES })
    await store.saveBuffer({ id: 'youngorph1aa', mime: 'image/png', buffer: PNG_BYTES })

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    await utimes(path.join(dir, 'keepref1aaaa.png'), thirtyDaysAgo, thirtyDaysAgo)
    await utimes(path.join(dir, 'oldorphan1aa.png'), thirtyDaysAgo, thirtyDaysAgo)

    const removed = await store.pruneUnreferenced(['这是文字 ![图](dsh-image:keepref1aaaa)'])
    assert.equal(removed, 1)
    const files = (await readdir(dir)).sort()
    assert.deepEqual(files, ['keepref1aaaa.png', 'youngorph1aa.png'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
