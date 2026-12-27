import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseReminder, reminderAt } from '../desktop/src/reminders.js'

async function pluginParseAlarm() {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('    const ALARM_LEAD_MS')
  const end = source.indexOf('    function defaultAlarmDraft')
  assert.ok(start > 0 && end > start, 'plugin alarm block exists')
  const window = { localStorage: { getItem: () => null, setItem: () => {} } }
  return new Function('window', source.slice(start, end) + '\nreturn parseAlarm')(window)
}

test('desktop and plugin parse reminders identically and reject rolled-over dates', async () => {
  const plugin = await pluginParseAlarm()
  const cases = [
    '!!2026-11-13 09:00 交周报\n正文',
    '!!2026-02-31 09:00 不存在的日子',
    '!!2026-13-01 09:00',
    '!!2026-11-13 25:00',
    '!!2026-11-13 09:00',
    '  !!2026-11-13T09:05 有空格分隔  ',
    'hello!!2026-11-13 09:00',
    '!!2026-11-13 09:00extra',
  ]
  for (const text of cases) {
    const desktop = parseReminder(text)
    const dsh = plugin(text)
    if (!dsh) {
      assert.equal(desktop, null, `both must reject: ${text}`)
    } else {
      assert.ok(desktop, `both must accept: ${text}`)
      assert.equal(desktop.at, dsh.at, `timestamp match: ${text}`)
      assert.equal(desktop.note, dsh.note, `label match: ${text}`)
    }
  }
  assert.equal(reminderAt('!!2026-02-31 09:00'), null)
  assert.ok(Number.isFinite(reminderAt('!!2026-11-13 09:00 有效')))
})
