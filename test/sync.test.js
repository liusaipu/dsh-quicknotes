import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { planFetchGroups, guessHost, normalizeAccount, SyncEngine } from '../lib/sync.js'
import { MemoStore } from '../lib/store.js'
import { buildNoteMessage } from '../lib/mime.js'

test('planFetchGroups splits by message count and byte budget', () => {
  const sizes = new Map([
    [1, 10 * 1024 * 1024],
    [2, 10 * 1024 * 1024],
    [3, 2 * 1024 * 1024],
  ])
  const groups = planFetchGroups([1, 2, 3], sizes, { maxCount: 40, maxBytes: 16 * 1024 * 1024 })
  assert.deepEqual(groups, [[1], [2, 3]])

  const many = Array.from({ length: 90 }, (_, i) => i + 1)
  const byCount = planFetchGroups(many, new Map(), { maxCount: 40, maxBytes: 1024 * 1024 * 1024 })
  assert.deepEqual(byCount.map((g) => g.length), [40, 40, 10])

  const singleHuge = planFetchGroups([7, 8], new Map([[7, 50 * 1024 * 1024], [8, 1024]]), { maxCount: 40, maxBytes: 16 * 1024 * 1024 })
  assert.deepEqual(singleHuge, [[7], [8]], 'oversized single message still gets fetched in its own group')
})

test('normalizeAccount validates inputs and guessHost knows common providers', () => {
  const account = normalizeAccount({ email: ' User@QQ.com ', password: 'x' })
  assert.equal(account.email, 'user@qq.com')
  assert.equal(account.host, 'imap.qq.com')
  assert.equal(account.port, 993)
  assert.equal(guessHost('a@gmail.com'), 'imap.gmail.com')
  assert.throws(() => normalizeAccount({ email: 'bad' }), /邮箱地址/)
})

class FakeImapClient {
  constructor(state) {
    this.state = state
    this.appended = []
    this.searchArgs = []
    this.fetched = []
    this.loggedOut = false
  }
  async connect() {}
  async login() {}
  async ensureMailbox() {}
  async select() {
    return { exists: this.state.messages.length, uidValidity: this.state.uidValidity }
  }
  async searchUidsSince(lastUid) {
    this.searchArgs.push(lastUid)
    // Simulate IMAP `n:*` returning the last message even below cursor.
    const all = this.state.uids.filter((u) => (lastUid > 0 ? u >= lastUid + 1 || u === this.state.uids.at(-1) : true))
    return [...new Set(all)].sort((a, b) => a - b)
  }
  async fetchMessages(uids) {
    this.fetched.push(uids)
    return uids
      .filter((uid) => this.state.uids.includes(uid))
      .map((uid) => ({ uid, raw: this.state.rawByUid[uid] }))
  }
  async fetchMessageSizes(uids) {
    return new Map(uids.map((uid) => [uid, 500]))
  }
  async append(folder, raw) {
    if (this.state.failAppend) throw new Error('APPEND rejected')
    this.appended.push(raw)
    return { uid: 999, uidValidity: this.state.uidValidity }
  }
  async logout() {
    this.loggedOut = true
  }
}

async function engineHarness(stateOverrides = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-engine-test-'))
  const store = new MemoStore({ file: path.join(dir, 'state.json') })
  await store.load()
  const rawRemote = buildNoteMessage({
    note: { id: 'remote-note-1', text: '来自另一台设备的笔记', createdAt: 1000, updatedAt: 1500, revBy: 'other-device', deleted: false },
    email: 'me@example.com',
  })
  const state = { messages: ['m'], uids: [10], rawByUid: { 10: rawRemote }, uidValidity: 'v1', ...stateOverrides }
  const clients = []
  const credentials = { resolve: async () => ({ value: 'secret-pw' }), set: async () => {}, unset: async () => {} }
  const engine = new SyncEngine({
    store,
    credentials,
    clientFactory: () => {
      const client = new FakeImapClient(state)
      clients.push(client)
      return client
    },
  })
  return { store, engine, state, clients, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test('SyncEngine merges remote notes, pushes pending notes and advances cursor', async () => {
  const h = await engineHarness()
  try {
    await h.store.setAccount({ email: 'me@example.com', host: 'imap.example.com', port: 993, secure: true, folder: 'DSH Notes' })
    await h.store.addNote('本地待推送笔记')
    const result = await h.engine.run('test')
    assert.equal(result.ok, true)
    assert.equal(h.clients.length, 1)
    const client = h.clients[0]
    assert.equal(client.appended.length, 1, 'one local note pushed')
    assert.equal(client.loggedOut, true, 'session closed cleanly')
    const snap = await h.store.snapshot()
    assert.equal(snap.pending, 0, 'all pushed notes marked synced')
    assert.ok(snap.notes.some((n) => n.text === '来自另一台设备的笔记'), 'remote note merged')
    assert.deepEqual(client.searchArgs, [0])
    assert.equal(h.store.state.sync.lastUid, 10)
  } finally {
    await h.cleanup()
  }
})

test('SyncEngine re-searches from 0 when UIDVALIDITY changes and records APPEND failures', async () => {
  const h = await engineHarness()
  try {
    await h.store.setAccount({ email: 'me@example.com', host: 'imap.example.com', port: 993, secure: true, folder: 'DSH Notes' })
    await h.store.addNote('需要重推的笔记')
    await h.engine.run('first')

    // Next run: server reports a new UIDVALIDITY -> cursor must reset to 0.
    h.state.uidValidity = 'v2'
    h.state.uids = [3, 4]
    h.state.rawByUid = {
      3: buildNoteMessage({ note: { id: 'n3', text: '新目录3', createdAt: 2000, updatedAt: 2001, revBy: 'other-device' }, email: 'me@example.com' }),
      4: buildNoteMessage({ note: { id: 'n4', text: '新目录4', createdAt: 2002, updatedAt: 2003, revBy: 'other-device' }, email: 'me@example.com' }),
    }
    await h.store.addNote('第二轮待推送失败')
    h.state.failAppend = true
    const failed = await h.engine.run('second')
    assert.equal(failed.ok, false, 'run catches errors instead of throwing')
    assert.deepEqual(h.clients[1].searchArgs, [0], 'UIDVALIDITY change re-searches from 0')
    assert.ok(h.store.state.sync.lastError, 'lastError recorded after APPEND failure')
    assert.equal(h.engine.running, null, 'running lock cleared after failure')
  } finally {
    await h.cleanup()
  }
})
