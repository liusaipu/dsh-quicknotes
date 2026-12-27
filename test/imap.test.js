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
