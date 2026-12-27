// Reminder syntax shared with the DSH plugin:
//   !!2026-11-13 09:00 交周报
// Pure helpers kept in their own module so tests can import them directly.

export const REMINDER_RE = /^!!\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?:\s+(.*))?$/

export function parseReminder(text) {
  const line = String(text || '').split('\n')[0].trim()
  const match = REMINDER_RE.exec(line)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const at = new Date(year, month - 1, day, hour, minute, 0, 0).getTime()
  if (!Number.isFinite(at)) return null
  const probe = new Date(at)
  // Reject rolled-over dates such as 2026-02-31 or 25:00.
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day ||
    probe.getHours() !== hour ||
    probe.getMinutes() !== minute
  ) {
    return null
  }
  return { at, note: (match[6] || '').trim() }
}

export function reminderAt(text) {
  const reminder = parseReminder(text)
  return reminder ? reminder.at : null
}
