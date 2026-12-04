// Working-day clocks and the reports-due list for suspicious transaction reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addWorkingDays, clockState, calendar, loadCalendar } from '../src/clocks.mjs';
import { createApp } from '../src/server.mjs';

// Malaysia time is UTC+8. 2026-11-06 is a Friday.
const myt = (iso) => Date.parse(iso + '+08:00'), iso = ms => new Date(ms + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const weekends = calendar();

test('next working day: weekdays, then across a weekend, to the end of that day in Malaysia time', () => {
  assert.equal(iso(addWorkingDays(myt('2026-11-04T10:00:00'), 1, weekends)), '2026-11-05 23:59');   // Wed to Thu
  assert.equal(iso(addWorkingDays(myt('2026-11-06T16:30:00'), 1, weekends)), '2026-11-09 23:59');   // Fri to Mon
  assert.equal(iso(addWorkingDays(myt('2026-11-07T09:00:00'), 1, weekends)), '2026-11-09 23:59');   // Saturday to Monday
  assert.equal(iso(addWorkingDays(myt('2026-11-04T10:00:00'), 3, weekends)), '2026-11-09 23:59');   // Wed + 3 working days
  assert.equal(iso(addWorkingDays(Date.parse('2026-11-04T17:00:00Z'), 1, weekends)), '2026-11-06 23:59', '01:00 Thursday in Malaysia is still Thursday: due Friday');
});

test('a loaded holiday calendar moves the deadline; none loaded is stated, never guessed', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'cal-')), 'h.json'); writeFileSync(f, JSON.stringify(['2026-11-09', '2026-11-10']));
  const cal = loadCalendar(f);
  assert.equal(cal.loaded, true); assert.match(cal.note, /2 public holidays/);
  assert.equal(iso(addWorkingDays(myt('2026-11-06T16:30:00'), 1, cal)), '2026-11-11 23:59');
  const none = loadCalendar(null); assert.equal(none.loaded, false); assert.match(none.note, /No public holidays loaded/);
  writeFileSync(f, JSON.stringify(['25 Dec 2026'])); assert.throws(() => loadCalendar(f), /Bad holiday date/);
  assert.throws(() => loadCalendar(join(tmpdir(), 'nope-cal.json')), /not found/);
});

test('clock states: on track, due today, overdue, done on time or late, no policy', () => {
  const due = myt('2026-11-09T23:59:59');
  assert.equal(clockState(due, myt('2026-11-06T10:00:00')), 'on_track');
  assert.equal(clockState(due, myt('2026-11-09T08:00:00')), 'due_today');
  assert.equal(clockState(due, myt('2026-11-10T00:01:00')), 'overdue');
  assert.equal(clockState(due, myt('2026-11-12T00:00:00'), myt('2026-11-09T12:00:00')), 'on_time');
  assert.equal(clockState(due, myt('2026-11-12T00:00:00'), myt('2026-11-10T09:00:00')), 'late');
  assert.equal(clockState(null, Date.now()), 'no_policy');
});

async function start(extra = {}) {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl'), ...extra });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port;
  return { app, call: (p, o = {}, u = 'aisha') => fetch(base + p, { ...o, headers: { 'x-user': u } }) };
}

test('reports-due: clocks start from the server time of each step, and the list shows state, owner and reference', async () => {
  let t = myt('2026-11-04T10:00:00');   // Wednesday
  const { app, call } = await start({ clock: () => t, reviewDays: 2 });
  try {
    const post = (path, action, reason, u) => call(path + '/review', { method: 'POST', body: JSON.stringify({ action, reason }) }, u);
    assert.equal((await post('/api/mule/NET-001', 'escalate', 'Pass-through within hours across accounts', 'aisha')).status, 200);
    assert.equal((await post('/api/mule/NET-002', 'escalate', 'Pass-through within hours across accounts', 'aisha')).status, 200);
    let d = await (await call('/api/reports-due')).json();
    assert.deepEqual(d.policy, { reviewDays: 2, source: 'bank setting' });
    assert.equal(d.calendar.loaded, false);
    assert.equal(d.tiles.waitingReview, 2); assert.equal(d.tiles.overdue, 0);
    assert.equal(d.rows.find(r => r.id === 'NET-001').clock, 'review');
    assert.equal(d.rows[0].dueAt.slice(0, 10), '2026-11-06', 'review due: 2 working days after Wednesday');

    t = myt('2026-11-05T09:00:00');
    assert.equal((await post('/api/mule/NET-001', 'establish', '', 'huda')).status, 200);
    d = await (await call('/api/reports-due')).json();
    const s = d.rows.find(r => r.id === 'NET-001');
    assert.deepEqual([s.clock, s.status, s.state, s.owner], ['submit', 'suspicion', 'on_track', 'Nurul Huda']);
    assert.equal(s.dueAt, new Date(myt('2026-11-06T23:59:59.999')).toISOString());

    t = myt('2026-11-07T10:00:00');   // Saturday: the submission deadline (Friday) has passed, and so has NET-002's review deadline
    d = await (await call('/api/reports-due')).json();
    assert.equal(d.tiles.overdue, 2); assert.equal(d.rows[0].state, 'overdue');
    assert.equal((await post('/api/mule/NET-001', 'file', 'FINS-TEST-9', 'huda')).status, 200);
    d = await (await call('/api/reports-due')).json();
    const f = d.rows.find(r => r.id === 'NET-001');
    assert.deepEqual([f.status, f.state, f.reference], ['filed', 'late', 'FINS-TEST-9']);
    assert.equal(d.tiles.submittedLate, 1); assert.equal(d.tiles.overdue, 1);
  } finally { await app.close(); }
});

test('reports-due: no review policy is shown as missing, never as a number', async () => {
  const { app, call } = await start({ reviewDays: { days: null, source: 'none' } });
  try {
    await call('/api/mule/NET-001/review', { method: 'POST', body: JSON.stringify({ action: 'escalate', reason: 'Pass-through within hours across accounts' }) });
    const d = await (await call('/api/reports-due')).json();
    assert.equal(d.policy.reviewDays, null);
    assert.deepEqual([d.rows[0].dueAt, d.rows[0].state], [null, 'no_policy']);
    assert.equal(d.tiles.overdue, 0);
  } finally { await app.close(); }
});
