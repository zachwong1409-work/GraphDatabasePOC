// Working-day clocks for suspicious transaction reports (BNM/RH/PD 030-14, paras 22.2.2 and 22.2.6).
//  - Submission clock: the Compliance Officer must submit "within the next working day" from the date they establish suspicion.
//    We read that as the end of the next working day, Malaysia time (UTC+8). That reading has not been confirmed with BNM.
//  - Review clock: the bank must set how long the officer may take to review an internal STR (para 22.2.2). BNM gives no figure,
//    so it is a setting. Nothing is assumed when it is missing.
// Public holidays differ by state and year. None are built in: the bank loads its own calendar, otherwise only Saturday and Sunday
// count as non-working days and the page says so.
import { readFileSync, existsSync } from 'node:fs';

const MYT = 8 * 3600e3, DAY = 864e5;
export const DEMO_REVIEW_DAYS = 3;
const dayNo = ms => Math.floor((ms + MYT) / DAY);                // whole days since 1970-01-01 in Malaysia time
const weekday = d => (d + 4) % 7;                                // 0 = Sunday (1970-01-01 was a Thursday)

// calendar file: ["2026-12-25", ...] or { "weekend": [0, 6], "holidays": ["2026-12-25", ...] } (weekday numbers, 0 = Sunday)
export function loadCalendar(path) {
  if (!path) return calendar([], [0, 6], false, 'Weekends only. No public holidays loaded.');
  if (!existsSync(path)) throw new Error('Holiday calendar file not found: ' + path);
  const raw = JSON.parse(readFileSync(path, 'utf8')), list = Array.isArray(raw) ? raw : raw.holidays, weekend = Array.isArray(raw) ? [0, 6] : raw.weekend ?? [0, 6];
  if (!Array.isArray(list) || !Array.isArray(weekend) || weekend.some(w => !Number.isInteger(w) || w < 0 || w > 6)) throw new Error('Bad holiday calendar file');
  for (const h of list) if (!/^\d{4}-\d{2}-\d{2}$/.test(h)) throw new Error('Bad holiday date: ' + h);
  return calendar(list, weekend, true, `${list.length} public holiday${list.length === 1 ? '' : 's'} loaded from the bank's calendar.`);
}
export function calendar(holidays = [], weekend = [0, 6], loaded = false, note = '') {
  const set = new Set(holidays.map(h => Math.floor(Date.parse(h + 'T00:00:00Z') / DAY)));
  return { loaded, note, weekend, holidays: holidays.length, working: d => !weekend.includes(weekday(d)) && !set.has(d) };
}

// the end (23:59:59.999 Malaysia time) of the n-th working day after the day of `startMs`
export function addWorkingDays(startMs, n, cal) {
  let d = dayNo(startMs);
  for (let left = n; left > 0;) { d++; if (cal.working(d)) left--; }
  return (d + 1) * DAY - MYT - 1;
}
// status of one clock. A finished item is judged by when it was finished, an open one by now.
export function clockState(dueMs, nowMs, doneMs = null) {
  if (dueMs == null) return 'no_policy';
  if (doneMs != null) return doneMs <= dueMs ? 'on_time' : 'late';
  if (nowMs > dueMs) return 'overdue';
  return dayNo(nowMs) === dayNo(dueMs) ? 'due_today' : 'on_track';
}
