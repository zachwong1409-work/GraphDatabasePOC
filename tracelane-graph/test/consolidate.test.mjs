// Alert consolidation: strong links group, weak links and hubs do not, and a case keeps its identity once someone has acted on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, alertId } from '../src/aml/detect.mjs';
import { consolidate, C } from '../src/aml/consolidate.mjs';
import { CaseLog, userOf } from '../src/cases.mjs';
import { createApp } from '../src/server.mjs';

const ds = generate(), graph = await new MemoryGraph().load(ds), alerts = await runDetection(graph, ds.asOf), ctx = graph.consolidationContext(ds.asOf);
const result = consolidate(graph.rawAlerts(), ctx), caseOf = id => result.cases.find(c => c.alerts.includes(id));
const idOf = (typology, note) => alertId(typology, ds.truth.find(t => t.typology === typology && t.note === note).key);

test('one customer behind structuring, a layering chain and a shared phone becomes one case, with the reasons shown', () => {
  const s = idOf('structuring', 'same customer as a layering chain and a shared phone'), l = idOf('layering', 'same customer as structuring and a shared phone');
  const c = caseOf(s);
  assert.ok(c && c.alerts.includes(l), 'structuring and layering share the account owner');
  assert.ok(c.typologies.includes('sanctions'), 'the shared phone pulls in the sanctions exposure');
  assert.ok(c.why.some(w => w.kind === 'customer' && /Faridah Aziz/.test(w.text) && w.alerts.length >= 2));
  assert.equal(c.score, 100, 'highest member score plus a bonus per extra typology, capped at 100');
});

test('alerts that belong together are joined; unrelated planted alerts are not', () => {
  const volkov = alertId('sanctions', ds.truth.find(t => t.typology === 'sanctions' && t.note === 'name matches the sanctions list').key);
  const lena = alertId('sanctions', ds.truth.find(t => t.note === 'shares a phone with a sanctioned person').key);
  assert.equal(caseOf(volkov), caseOf(lena), 'a sanctioned person and a phone-sharer are one story');
  const haddad = alertId('sanctions', ds.truth.find(t => t.note === 'listed only 20 days ago').key), meridian = alertId('hidden_ownership', ds.truth.find(t => t.note === '56% through one intermediate company').key);
  assert.equal(caseOf(haddad), caseOf(meridian));
  assert.notEqual(caseOf(volkov), caseOf(haddad), 'two different sanctioned people stay apart');
  for (const t of ['structuring', 'cycle', 'mule']) for (const a of alerts.filter(x => x.typology === t && !(t === 'structuring' && /same customer/.test(ds.truth.find(y => alertId(y.typology, y.key) === x.id)?.note ?? '')))) assert.equal(caseOf(a.id), undefined, `${a.id} stands alone`);
  assert.equal(result.cases.reduce((n, c) => n + c.alerts.length, 0) + result.standalone.length, alerts.length, 'every alert is in exactly one place');
  assert.equal(result.hubs.length, 0);
});

// constructed alerts: a payroll company paying many unrelated customers must not glue their alerts together
const mk = (id, o = {}) => ({ id, typology: 'structuring', score: 70, total: 1000, accounts: [], subjects: [], customers: [], evidence: null, ...o });
const mkctx = (owners, idents = {}, users = {}) => ({ ownerOf: a => owners[a] ?? null, nameOf: c => c, identsOf: c => idents[c] ?? [], usersOf: i => users[i] ?? 1 });

test('a shared counterparty is context only, and an entity shared by too many alerts is ignored rather than glueing cases together', () => {
  const owners = { A1: 'C1', A2: 'C2', A3: 'C3' };
  const three = [mk('X1', { subjects: ['A1'], accounts: ['A1', 'PAYROLL'] }), mk('X2', { subjects: ['A2'], accounts: ['A2', 'PAYROLL'] }), mk('X3', { subjects: ['A3'], accounts: ['A3'] })];
  const r = consolidate(three, mkctx(owners));
  assert.equal(r.cases.length, 0, 'only a counterparty in common: no case');
  const same = consolidate([...three, mk('X4', { subjects: ['A1'], accounts: ['A1', 'PAYROLL'] })], mkctx(owners));
  assert.equal(same.cases.length, 1); assert.deepEqual(same.cases[0].alerts.sort(), ['X1', 'X4']);
  assert.ok(same.cases[0].weak.length === 0 || same.cases[0].weak.every(w => w.kind === 'counterparty'));
  // one phone used by ten customers: a hub by user count
  const ph = { id: 'phone:0123', kind: 'phone', value: '0123456789' }, many = Array.from({ length: 10 }, (_, i) => mk('H' + i, { subjects: ['B' + i] })), own = Object.fromEntries(many.map((_, i) => ['B' + i, 'D' + i])), id = Object.fromEntries(many.map((_, i) => ['D' + i, [ph]]));
  assert.equal(consolidate(many, mkctx(own, id, { 'phone:0123': 10 })).cases.length, 0, 'a shared phone with ten users is not a link');
  assert.equal(consolidate(many.slice(0, 3), mkctx(own, id, { 'phone:0123': 3 })).cases.length, 1, 'the same phone with three users is');
  // an entity touching more alerts than the hub limit is reported, not used
  const flood = Array.from({ length: C.hubAlerts + 1 }, (_, i) => mk('F' + i, { subjects: ['SAME'] }));
  const fr = consolidate(flood, mkctx({ SAME: 'CX' }));
  assert.equal(fr.cases.length, 0); assert.ok(fr.hubs.length >= 1 && fr.hubs[0].alerts === flood.length);
});

test('a split alert is never grouped again', () => {
  const owners = { A1: 'C1', A2: 'C1', A3: 'C1' }, three = [mk('X1', { subjects: ['A1'] }), mk('X2', { subjects: ['A2'] }), mk('X3', { subjects: ['A3'] })];
  assert.deepEqual(consolidate(three, mkctx(owners)).cases[0].alerts.sort(), ['X1', 'X2', 'X3']);
  const r = consolidate(three, mkctx(owners), { splits: new Set(['X3']) });
  assert.deepEqual(r.cases[0].alerts.sort(), ['X1', 'X2']); assert.deepEqual(r.standalone, ['X3']);
});

test('case review: the Compliance Officer route applies, identity survives new members, and a split is logged with a reason', () => {
  const log = new CaseLog(join(mkdtempSync(join(tmpdir(), 'case-')), 'c.jsonl')), aisha = userOf('aisha'), huda = userOf('huda'), members = ['AL-a', 'AL-b', 'AL-c'];
  log.caseReview('CS-AL-a', aisha, 'escalate', 'Three alerts on one customer', members);
  assert.throws(() => log.caseReview('CS-AL-a', aisha, 'establish', '', members), /Compliance Officer/);
  log.caseReview('CS-AL-a', huda, 'establish', '', members);
  assert.equal(log.caseState('CS-AL-a').status, 'suspicion');
  assert.throws(() => log.caseSplit('CS-AL-a', aisha, 'AL-c', 'short', members), /at least 10/);
  assert.throws(() => log.caseSplit('CS-AL-a', aisha, 'AL-zzz', 'not part of this at all', members), /not in this case/);
  assert.throws(() => log.caseSplit('CS-AL-a', aisha, 'AL-b', 'a long enough reason', ['AL-a', 'AL-b']), /single alert/);
  log.caseSplit('CS-AL-a', aisha, 'AL-c', 'Different customer, same bank branch', members);
  assert.deepEqual([...log.caseSplits()], ['AL-c']);
  assert.deepEqual([...log.actedCases()[0].members].sort(), members);
  assert.equal(log.verify().ok, true); assert.equal(new CaseLog(log.path).caseState('CS-AL-a').status, 'suspicion');
});

test('server: cases list and detail, review with new members flagged, split, reports-due row, bad input refused', async () => {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port, call = (p, o = {}, u = 'aisha') => fetch(base + p, { ...o, headers: { 'x-user': u } });
  const post = (p, b, u) => call(p, { method: 'POST', body: JSON.stringify(b) }, u);
  try {
    const list = await (await call('/api/aml/cases')).json();
    assert.equal(list.alerts, 19); assert.equal(list.cases.length, 3); assert.equal(list.cases.reduce((n, c) => n + c.alerts.length, 0) + list.standalone.length, 19);
    const big = list.cases.find(c => c.alerts.length === 5), url = '/api/aml/cases/' + encodeURIComponent(big.id);
    const d = await (await call(url)).json();
    assert.equal(d.case.members.length, 5); assert.ok(d.case.members.every(m => m.summary && m.typologyLabel && m.ownStatus === 'open')); assert.equal(d.state.status, 'open'); assert.equal(d.params.typologyBonus, C.typologyBonus, 'the page needs the grouping parameters');
    assert.equal((await call('/api/aml/cases/CS-nope')).status, 404);
    const member = await (await call('/api/aml/' + encodeURIComponent(big.alerts[0]))).json();
    assert.deepEqual([member.inCase.id, member.inCase.size], [big.id, 5], 'an alert page knows its case');
    assert.equal((await post(url + '/review', { action: 'escalate', reason: 'short' })).status, 400);
    assert.equal((await post(url + '/review', { action: 'escalate', reason: 'One customer behind five alerts' })).status, 200);
    assert.equal((await post(url + '/review', { action: 'establish' }, 'daniel')).status, 403);
    assert.equal((await post(url + '/review', { action: 'establish' }, 'huda')).status, 200);
    const split = await post(url + '/split', { alertId: big.alerts[4], reason: 'Different customer entirely' });
    assert.equal(split.status, 200);
    const after = await (await call('/api/aml/cases')).json(), again = after.cases.find(c => c.id === big.id);
    assert.equal(again.alerts.length, 4, 'the split alert left the case'); assert.equal(again.status, 'suspicion', 'the case kept its review state'); assert.ok(after.standalone.includes(big.alerts[4]));
    const due = await (await call('/api/reports-due')).json();
    assert.ok(due.rows.some(r => r.kind === 'case' && r.id === big.id && r.status === 'suspicion'));
    assert.equal((await call('/api/aml/cases?days=7')).status, 400);
  } finally { await app.close(); }
});
