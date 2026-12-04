// Typology alerts ported from the earlier aml-graph build, plus their review workflow in TraceLane's case log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, alertId, P, DAY, TYPOLOGIES } from '../src/aml/detect.mjs';
import { BNM_MAP } from '../src/aml/bnm.mjs';
import { norm } from '../src/aml/gen.mjs';
import * as Q from '../src/aml/cypher.mjs';
import { CaseLog, userOf } from '../src/cases.mjs';
import { createApp } from '../src/server.mjs';

const ds = generate(), graph = await new MemoryGraph().load(ds), alerts = await runDetection(graph, ds.asOf), ids = new Set(alerts.map(a => a.id));

test('dataset is deterministic', () => assert.deepEqual(generate().transfers.slice(0, 100), ds.transfers.slice(0, 100)));

test('every planted typology is detected', () => {
  const planted = ds.truth.filter(t => !t.decoy);
  assert.equal(planted.length, 19);
  for (const t of planted) assert.ok(ids.has(alertId(t.typology, t.key)), `missed ${t.typology} ${t.key}`);
});

test('look-alike decoys raise no alert, and ordinary customers raise none', () => {
  for (const t of ds.truth.filter(t => t.decoy)) assert.ok(!ids.has(alertId(t.typology, t.key)), `false positive: ${t.typology} (${t.note})`);
  assert.equal(alerts.length, ds.truth.filter(t => !t.decoy).length, alerts.map(a => a.id).join('\n'));
});

test('alerts carry evidence, a score and a plain-language summary', () => {
  for (const a of alerts) {
    assert.ok(a.summary && a.score >= 60 && a.score <= 100, a.id);
    assert.ok(a.transfers.length >= 3 || a.evidence, a.id);
  }
});

test('ownership alerts report effective share and layers; a name written differently still matches', () => {
  const texts = alerts.filter(a => a.typology === 'hidden_ownership').map(a => a.summary).join('\n');
  assert.match(texts, /56% effective ownership by sanctioned Haddad, Omar through 2 layers/);
  assert.match(texts, /36% effective ownership by politically exposed Idris, Hajar through 3 layers/);
  assert.deepEqual(alerts.filter(a => a.typology === 'sanctions' && a.hops === 0).map(a => a.listName).sort(), ['Haddad, Omar', 'Volkov, Dmitri']);
});

test('point in time: nothing before the activity, and a person listed later is not flagged earlier', async () => {
  assert.equal((await runDetection(await new MemoryGraph().load(ds), ds.asOf - 200 * DAY)).length, 0);
  const early = new Set((await runDetection(await new MemoryGraph().load(ds), ds.asOf - 30 * DAY)).map(a => a.id));
  assert.ok(!early.has(alertId('sanctions', ds.truth.find(t => t.note === 'listed only 20 days ago').key)));
});

test('every Cypher parameter has a value', () => {
  const supplied = new Set([...Object.keys(P), 'asOf']);
  for (const [name, q] of Object.entries(Q.DETECTIONS)) for (const [, p] of q.matchAll(/\$(\w+)/g)) assert.ok(supplied.has(p), `${name} uses ${p}`);
});

test('review workflow: reason needed, Compliance Officer files after establishing suspicion, all of it chained', () => {
  const log = new CaseLog(join(mkdtempSync(join(tmpdir(), 'aml-')), 'c.jsonl')), aisha = userOf('aisha'), priya = userOf('priya'), huda = userOf('huda'), id = alerts[0].id;
  assert.throws(() => log.amlReview(id, aisha, 'dismiss', 'no'), /10 characters/);
  assert.throws(() => log.amlReview(id, huda, 'establish', ''), /raised as an internal report/);
  log.amlReview(id, aisha, 'escalate', 'Structuring just under the limit, eight deposits');
  assert.throws(() => log.amlReview(id, aisha, 'file', ''), /Compliance Officer/);
  assert.throws(() => log.amlReview(id, priya, 'escalate', 'again and again'), /already has a decision/);
  log.amlReview(id, huda, 'establish', '');
  log.amlReview(id, huda, 'file', '');
  assert.equal(log.amlState(id).status, 'filed');
  assert.equal(log.muleState('NET-001').status, 'open', 'alert and mule cases do not mix');
  assert.deepEqual(Object.keys(log.amlSummary()), [id]);
  assert.equal(log.verify().ok, true);
  assert.equal(new CaseLog(log.path).verify().ok, true);
  assert.throws(() => log.amlReview(id, priya, 'reopen', 'second thoughts'), /submitted/);
});

test('records written before the Compliance Officer role (an approver filing an escalated case) still read the same', () => {
  const log = new CaseLog(null), aisha = userOf('aisha'), priya = userOf('priya');
  const row = (decision, by) => log.events.push({ seq: log.events.length + 1, at: '2026-11-02T03:00:00.000Z', caseId: 'AML:AL-old', type: 'aml_review', decision, final: true, override: false, by, reason: decision === 'escalate' ? 'Old style escalation reason' : '', snapshot: null, prev: '', hash: '' });
  row('escalate', aisha); row('file', priya);
  const s = log.amlState('AL-old');
  assert.equal(s.status, 'filed'); assert.equal(s.filedBy.id, 'priya'); assert.equal(s.by.id, 'aisha'); assert.equal(s.suspicionAt, null, 'no clock is invented for it');
});

test('server: list, detail with evidence and Cypher, review recorded, bad input refused', async () => {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port, call = (p, o = {}, u = 'aisha') => fetch(base + p, { ...o, headers: { 'x-user': u } });
  try {
    const list = await (await call('/api/aml')).json();
    assert.equal(list.alerts.length, 19);
    assert.equal(list.score.found, 19);
    assert.equal(list.score.decoysFlagged.length, 0);
    assert.equal(list.score.unexplained.length, 0);
    assert.ok((await (await call('/api/aml?days=60')).json()).alerts.length < 19, 'replay sees less');
    assert.equal((await call('/api/aml?days=7')).status, 400, 'only the offered replay dates');
    const a = list.alerts.find(x => x.typology === 'hidden_ownership'), url = '/api/aml/' + encodeURIComponent(a.id);
    const d = await (await call(url)).json();
    assert.ok(d.network.nodes.some(n => n.type === 'listed'));
    assert.match(d.cypher, /MATCH/);
    assert.equal(d.state.status, 'open');
    assert.equal((await call('/api/aml/' + encodeURIComponent('AL-nope-1'))).status, 404);
    const post = (action, reason, u) => call(url + '/review', { method: 'POST', body: JSON.stringify({ action, reason }) }, u);
    assert.equal((await post('escalate', 'short')).status, 400);
    assert.equal((await post('escalate', 'A sanctioned person owns more than 25% through one company')).status, 200);
    assert.equal((await post('file', '', 'daniel')).status, 403, 'an analyst cannot mark filed');
    assert.equal((await post('file', '', 'priya')).status, 403, 'nor can an approver');
    assert.equal((await post('file', '', 'huda')).status, 409, 'suspicion must be established first');
    assert.equal((await post('establish', '', 'huda')).status, 200);
    assert.equal((await post('file', 'FINS-TEST-1', 'huda')).status, 200);
    assert.equal((await (await call('/api/aml')).json()).alerts.find(x => x.id === a.id).status, 'filed');
    assert.equal((await (await call('/api/audit')).json()).events.filter(e => e.type === 'aml_review').length, 3);
  } finally { await app.close(); }
});

test('structuring follows the RM25,000 daily cash threshold, and its alerts say so', () => {
  assert.equal(P.limit, 25000);
  const s = alerts.filter(a => a.typology === 'structuring');
  assert.ok(s.length >= 2);
  for (const a of s) assert.match(a.summary, /MYR 20,000 to MYR 25,000/);
});

// BNM para 14A.9.6(a): beneficial owners are those holding "more than twenty-five percent", so exactly 25% must not alert.
async function ownershipAlerts(pct) {
  const asOf = Date.UTC(2026, 11, 1), since = asOf - 100 * DAY;
  const c = (id, name, type) => ({ id, name, type, country: 'MY', risk: 'low', pep: false, nameKey: norm(name) });
  const g = await new MemoryGraph().load({
    customers: [c('P1', 'Test Person', 'person'), c('A', 'Alpha Sdn Bhd', 'company'), c('B', 'Beta Sdn Bhd', 'company')],
    accounts: [], transfers: [], identifiers: [],
    holdings: [{ from: 'P1', to: 'A', pct, since }, { from: 'A', to: 'B', pct: 0.5, since }],
    listed: [{ id: 'L1', name: 'Person, Test', nameKey: norm('Person, Test'), list: 'SANCTIONS', country: 'XX', listedAt: since }]
  });
  return (await runDetection(g, asOf)).filter(a => a.typology === 'hidden_ownership');
}
test('hidden ownership needs more than 25% effective ownership, not exactly 25%', async () => {
  assert.equal((await ownershipAlerts(0.5)).length, 0, '0.5 x 0.5 = exactly 25%');
  const over = await ownershipAlerts(0.52);
  assert.equal(over.length, 1, '0.52 x 0.5 = 26%');
  assert.match(over[0].summary, /26% effective ownership/);
});

test('every rule has a BNM mapping, close matches are cited, and the gaps are stated rather than hidden', () => {
  for (const id of Object.keys(TYPOLOGIES)) {
    const m = BNM_MAP[id];
    assert.ok(m && Array.isArray(m.flags), id);
    for (const f of m.flags) { assert.match(f.id, /^A4a-\d+$/); assert.ok(['close', 'partial'].includes(f.fit)); assert.ok(f.text.length > 20); }
    if (!m.flags.length) assert.ok(m.note.length > 40, `${id} has no Appendix 4a example, so it must say so`);
  }
  assert.equal(BNM_MAP.cycle.flags.length, 0, 'circular flow is not a BNM-listed example');
});
