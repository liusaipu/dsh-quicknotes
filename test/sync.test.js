import test from 'node:test'
import assert from 'node:assert/strict'
import { planFetchGroups, guessHost, normalizeAccount } from '../lib/sync.js'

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
