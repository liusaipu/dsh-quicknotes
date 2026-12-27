import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

function invoke(handler, { method = 'GET', url = '/flomo/api', body } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.headers = {}
    const res = {
      setHeader() {},
      writeHead(status) {
        this.status = status
      },
      end(payload) {
        resolve({ status: this.status, body: payload ? JSON.parse(payload) : null })
      },
    }
    const done = handler(req, res)
    if (body !== undefined) {
      queueMicrotask(() => {
        req.emit('data', Buffer.from(JSON.stringify(body)))
        req.emit('end')
      })
    }
    done.catch(reject)
  })
}

test('Host GET supports version short-circuit and POST create bumps version', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'dsh-home-api-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const apiHandlers = new Map()
  const disposers = []
  try {
    const ctx = {
      webServer: {
        getOrigin: () => 'http://127.0.0.1:8787',
        register(route) {
          apiHandlers.set(route.path, route.handler)
          return () => apiHandlers.delete(route.path)
        },
      },
      credentials: {
        resolve: async () => null,
        set: async () => {},
        unset: async () => {},
      },
      effect(fn) {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    }
    apply(ctx)
    const handler = apiHandlers.get('/flomo/api')
    assert.ok(handler, 'API handler registered')

    const initial = await invoke(handler)
    assert.equal(initial.status, 200)
    assert.equal(initial.body.ok, true)
    assert.equal(initial.body.notes.length, 0)
    const v1 = initial.body.version

    const unchanged = await invoke(handler, { url: `/flomo/api?notebook=${initial.body.active}&version=${v1}` })
    assert.equal(unchanged.body.unchanged, true)
    assert.equal(unchanged.body.notes, undefined)

    const created = await invoke(handler, {
      method: 'POST',
      body: { action: 'create', text: '第一条测试笔记', notebook: initial.body.active },
    })
    assert.equal(created.status, 200)
    assert.equal(created.body.notes.length, 1)
    assert.ok(created.body.version > v1)

    // Without an account, manual sync resolves immediately and reports syncing:false
    // only once the run has finished (no optimistic fake syncing flag).
    const synced = await invoke(handler, {
      method: 'POST',
      body: { action: 'sync', notebook: initial.body.active },
    })
    assert.equal(synced.status, 200)
    assert.equal(synced.body.syncing, false)

    for (const dispose of disposers) dispose()
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
})
