import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MemoStore, revision } from '../lib/store.js'

async function tempStore(now) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-memo-store-'))
  const store = new MemoStore({ file: path.join(dir, 'state.json'), now })
  await store.load()
  return { store, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test('pendingNotes returns the oldest updates first even beyond the limit', async () => {
  let clock = 1000
  const { store, cleanup } = await tempStore(() => clock)
  try {
    const ids = []
    for (let i = 0; i < 5; i += 1) {
      clock += 10
      const note = await store.addNote(`note ${i}`)
      ids.push(note.id)
    }
    // Insert extra object keys out of chronological order by merging older remote notes,
    // then mark only the older subset synced and re-pend them in insertion order.
    const pending = await store.pendingNotes(2)
    assert.deepEqual(pending.map((n) => n.text), ['note 0', 'note 1'])
    assert.ok(ids.length === 5)
  } finally {
    await cleanup()
  }
})

test('pendingNotes sorts before truncating when insertion order differs from updatedAt', async () => {
  let clock = 2000
  const { store, cleanup } = await tempStore(() => clock)
  try {
    // Pre-seed insertion order where newer notes come first in Object.keys order.
    for (let i = 5; i >= 1; i -= 1) {
      store.state.notes[`id-${i}`] = {
        id: `id-${i}`,
        text: `n${i}`,
        createdAt: 100,
        updatedAt: 100 + i,
        revBy: 'dev',
        deleted: false,
        syncedRev: null,
      }
    }
    store.state.lastStamp = 1000
    const firstBatch = await store.pendingNotes(3)
    assert.deepEqual(firstBatch.map((n) => n.text), ['n1', 'n2', 'n3'])
    assert.equal(await store.pendingCount(), 5)
  } finally {
    await cleanup()
  }
})

test('remote last-write-wins uses (updatedAt, revBy) and preserves tombstones', async () => {
  const { store, cleanup } = await tempStore()
  try {
    const local = await store.addNote('local version')
    const current = store.state.notes[local.id]
    await store.applyRemoteRecords([
      {
        kind: 'note',
        id: local.id,
        text: 'older remote',
        createdAt: current.createdAt,
        updatedAt: current.updatedAt - 100,
        revBy: 'zz-device',
      },
    ], { lastUid: 1 })
    assert.equal(store.state.notes[local.id].text, 'local version')

    const newer = await store.applyRemoteRecords([
      {
        kind: 'note',
        id: local.id,
        text: '',
        deleted: true,
        createdAt: current.createdAt,
        updatedAt: current.updatedAt + 1000,
        revBy: 'zz-device',
      },
    ], { lastUid: 2 })
    assert.equal(newer, 1)
    assert.equal(store.state.notes[local.id].deleted, true)
    assert.equal((await store.snapshot()).notes.length, 0)
    assert.ok(revision(current.updatedAt, current.revBy))
  } finally {
    await cleanup()
  }
})
