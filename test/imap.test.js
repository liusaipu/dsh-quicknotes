import test from 'node:test'
import assert from 'node:assert/strict'
import { ImapClient } from '../lib/imap.js'

function clientWithSearchLines(lines) {
  const client = Object.create(ImapClient.prototype)
  client.commands = []
  client.command = async (line) => {
    client.commands.push(line)
    return { status: 'OK', text: 'A01 OK', lines }
  }
  return client
}

test('searchUidsSince ignores UIDs at or below the cursor (IMAP n:* quirk)', async () => {
  const client = clientWithSearchLines(['* SEARCH 48 50 51 90', '* SEARCH 90 95'])
  const uids = await client.searchUidsSince(50)
  assert.deepEqual(uids, [51, 90, 95])
  assert.deepEqual(client.commands, ['UID SEARCH UID 51:*'])
})

test('searchUidsSince returns empty when the server only matches the last existing UID', async () => {
  const client = clientWithSearchLines(['* SEARCH 50'])
  assert.deepEqual(await client.searchUidsSince(50), [])
})

test('searchUidsSince from 0 searches ALL and sorts results', async () => {
  const client = clientWithSearchLines(['* SEARCH 9 3 12'])
  assert.deepEqual(await client.searchUidsSince(0), [3, 9, 12])
  assert.deepEqual(client.commands, ['UID SEARCH ALL'])
})

function makeBufferedReader() {
  const client = Object.create(ImapClient.prototype)
  client.queue = []
  client.queuedBytes = 0
  client.wake = null
  client.failure = null
  client.closed = false
  client.debug = false
  client.feed = (buffer) => {
    if (buffer.length > 0) {
      client.queue.push(buffer)
      client.queuedBytes += buffer.length
    }
    client._wake()
  }
  return client
}

test('buffered reader handles literals and CRLF split across many chunks', async () => {
  const payload = Buffer.alloc(512 * 1024, 0)
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) % 251
  const head = Buffer.from(`* 1 FETCH (UID 5 BODY.PEEK[] {${payload.length}}\r\n`)
  const tail = Buffer.from(')\r\nA01 OK (done)\r\n')
  const full = Buffer.concat([head, payload, tail])

  const client = makeBufferedReader()
  const reading = client._readResponse('A01')
  // Feed in irregular chunks, deliberately splitting CRLF boundaries.
  let offset = 0
  while (offset < full.length) {
    const step = Math.min(full.length - offset, (offset % 9973) + 1)
    client.feed(full.subarray(offset, offset + step))
    offset += step
    await new Promise((resolve) => setImmediate(resolve))
  }

  const response = await reading
  assert.equal(response.status, 'OK')
  assert.equal(response.items.length, 2, 'one FETCH item plus the tagged completion item')
  const fetchItem = response.items[0]
  assert.match(fetchItem.text, /^\* 1 FETCH/)
  assert.equal(response.items[1].text, 'A01 OK (done)')
  assert.equal(fetchItem.literals.length, 1)
  assert.equal(fetchItem.literals[0].length, payload.length)
  assert.ok(fetchItem.literals[0].equals(payload), 'literal bytes intact without O(n^2) concatenation')
  assert.equal(client.queuedBytes, 0, 'all queued bytes consumed')
})

test('fetchMessageSizes parses UID and RFC822.SIZE pairs', async () => {
  const client = Object.create(ImapClient.prototype)
  client.command = async (line) => ({
    status: 'OK',
    lines: [`* 1 FETCH (UID 10 RFC822.SIZE 2048)`, `* 2 FETCH (RFC822.SIZE 4096 UID 20)`],
  })
  const sizes = await client.fetchMessageSizes([10, 20])
  assert.equal(sizes.get(10), 2048)
  assert.equal(sizes.get(20), 4096)
})
