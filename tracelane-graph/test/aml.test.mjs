// Typology alerts ported from the earlier aml-graph build, plus their review workflow in TraceLane's case log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, alertId, P, DAY } from '../src/aml/detect.mjs';
import * as Q from '../src/aml/cypher.mjs';
import { CaseLog, userOf } from '../src/cases.mjs';
import { createApp } from '../src/server.mjs';

const ds = generate(), graph = await new MemoryGraph().load(ds), alerts = await runDetection(graph, ds.asOf), ids = new Set(alerts.map(a => a.id));

test('dataset is deterministic', () => assert.deepEqual(generate().transfers.slice(0, 100), ds.transfers.slice(0, 100)));

test('every planted typology is detected', () => {
  const planted = ds.truth.filter(t => !t.decoy);
  assert.equal(planted.length, 16);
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

test('review workflow: reason needed, only a different approver files, all of it chained', () => {
  const log = new CaseLog(join(mkdtempSync(join(tmpdir(), 'aml-')), 'c.jsonl')), aisha = userOf('aisha'), priya = userOf('priya'), marcus = userOf('marcus'), id = alerts[0].id;
  assert.throws(() => log.amlReview(id, aisha, 'dismiss', 'no'), /10 characters/);
  assert.throws(() => log.amlReview(id, aisha, 'file', 'x'), /escalated alert/);
  log.amlReview(id, aisha, 'escalate', 'Structuring just under the limit, eight deposits');
  assert.throws(() => log.amlReview(id, aisha, 'file', ''), /approver/);
  assert.throws(() => log.amlReview(id, priya, 'escalate', 'again and again'), /already has a decision/);
  log.amlReview(id, priya, 'file', '');
  assert.equal(log.amlState(id).status, 'filed');
  assert.equal(log.muleState('NET-001').status, 'open', 'alert and mule cases do not mix');
  assert.deepEqual(Object.keys(log.amlSummary()), [id]);
  assert.equal(log.verify().ok, true);
  assert.equal(new CaseLog(log.path).verify().ok, true);
  assert.throws(() => log.amlReview(id, marcus, 'reopen', 'second thoughts'), /filed/);
});

test('server: list, detail with evidence and Cypher, review recorded, bad input refused', async () => {
  const app = await createApp({ forceMemory: true, quiet: true, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + app.server.address().port, call = (p, o = {}, u = 'aisha') => fetch(base + p, { ...o, headers: { 'x-user': u } });
  try {
    const list = await (await call('/api/aml')).json();
    assert.equal(list.alerts.length, 16);
    assert.equal(list.score.found, 16);
    assert.equal(list.score.decoysFlagged.length, 0);
    assert.equal(list.score.unexplained.length, 0);
    assert.ok((await (await call('/api/aml?days=60')).json()).alerts.length < 16, 'replay sees less');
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
    assert.equal((await post('file', '', 'priya')).status, 200);
    assert.equal((await (await call('/api/aml')).json()).alerts.find(x => x.id === a.id).status, 'filed');
    assert.equal((await (await call('/api/audit')).json()).events.filter(e => e.type === 'aml_review').length, 2);
  } finally { await app.close(); }
});
