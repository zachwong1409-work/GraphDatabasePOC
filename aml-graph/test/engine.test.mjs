import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { runDetection, alertId, P, DAY } from '../src/detect.mjs';
import * as Q from '../src/cypher.mjs';

const ds = generate();
const graph = await new MemoryGraph().load(ds);
const alerts = await runDetection(graph, ds.asOf);
const ids = new Set(alerts.map(a => a.id));

test('dataset is deterministic', () => assert.deepEqual(generate().transfers.slice(0, 100), ds.transfers.slice(0, 100)));

test('every planted typology is detected', () => {
  const planted = ds.truth.filter(t => !t.decoy);
  assert.equal(planted.length, 16);
  for (const t of planted) assert.ok(ids.has(alertId(t.typology, t.key)), `missed ${t.typology} ${t.key}`);
});

test('look-alike decoys raise no alert', () => {
  for (const t of ds.truth.filter(t => t.decoy)) assert.ok(!ids.has(alertId(t.typology, t.key)), `false positive: ${t.typology} ${t.key} (${t.note})`);
});

test('ordinary customers raise no alert', () => assert.equal(alerts.length, ds.truth.filter(t => !t.decoy).length, alerts.map(a => a.id).join('\n')));

test('alerts carry evidence, a score and a plain-language summary', () => {
  for (const a of alerts) {
    assert.ok(a.summary && a.score >= 60 && a.score <= 100, a.id);
    assert.ok(a.transfers.length >= 3 || a.evidence, a.id);
    assert.ok(a.transfers.every(id => graph.tById.has(id)), a.id);
  }
});

test('phase 2: ownership alerts report effective share and layers', () => {
  const by = Object.fromEntries(alerts.filter(a => a.typology === 'hidden_ownership').map(a => [a.summary, a]));
  const texts = Object.keys(by).join('\n');
  assert.match(texts, /56% effective ownership by sanctioned Haddad, Omar through 2 layers/);
  assert.match(texts, /45% effective ownership by politically exposed Idris, Hajar through 2 layers/);
  assert.match(texts, /36% effective ownership by politically exposed Idris, Hajar through 3 layers/);
});

test('phase 2: a name written differently still matches the watchlist', () => {
  const direct = alerts.filter(a => a.typology === 'sanctions' && a.hops === 0).map(a => a.listName).sort();
  assert.deepEqual(direct, ['Haddad, Omar', 'Volkov, Dmitri']);
});

test('phase 2: network alert detail returns a graph of customers, identifiers and list entries', async () => {
  const ring = alerts.find(a => a.typology === 'id_ring' && a.count === 5);
  const d = await graph.alert(ring.id);
  assert.equal(d.network.nodes.filter(n => n.type === 'identifier').length, 1);
  assert.equal(d.network.nodes.length, 6);
  assert.equal(d.network.edges.length, 5);
  assert.ok(ring.highRisk && ring.score === 75);
  const own = await graph.alert(alerts.find(a => a.typology === 'hidden_ownership' && a.hops === 3).id);
  assert.ok(own.network.nodes.some(n => n.type === 'listed'));
});

test('phase 2: point-in-time, a person listed later is not flagged earlier', async () => {
  const g = await new MemoryGraph().load(ds);
  const early = new Set((await runDetection(g, ds.asOf - 30 * DAY)).map(a => a.id));
  const s3 = ds.truth.find(t => t.note === 'listed only 20 days ago');
  assert.ok(!early.has(alertId('sanctions', s3.key)));
  assert.ok([...early].some(id => id.startsWith('AL-hidden_ownership-')), 'the PEP chains were already visible');
  assert.ok(!ds.truth.filter(t => t.typology === 'hidden_ownership' && !t.decoy && t.note.startsWith('56%')).some(t => early.has(alertId(t.typology, t.key))));
});

test('a high-risk or PEP owner raises the score', () => {
  const chain = alerts.find(a => a.typology === 'layering' && a.highRisk);
  assert.ok(chain, 'chain with a PEP owner');
  assert.equal(chain.score, Math.min(100, 65 + (chain.hops - 3) * 8 + 10));
});

test('point-in-time: nothing is found before the activity happened', async () => {
  const g = await new MemoryGraph().load(ds);
  assert.equal((await runDetection(g, ds.asOf - 200 * DAY)).length, 0);
});

test('case workflow: decision is recorded and survives a re-run', async () => {
  const g = await new MemoryGraph().load(ds);
  await runDetection(g, ds.asOf);
  const [first] = await g.listAlerts();
  assert.equal(await g.decide(first.id, { outcome: 'escalate', reason: 'Linked to known mule network', by: 'A2' }), true);
  await runDetection(g, ds.asOf);
  const d = await g.alert(first.id);
  assert.equal(d.alert.status, 'escalated');
  assert.equal(d.decisions.length, 1);
  assert.equal((await g.listAlerts('open')).length, ds.truth.filter(t => !t.decoy).length - 1);
  assert.equal(await g.decide('AL-missing', { outcome: 'dismiss', reason: 'x', by: 'A2' }), false);
});

test('every Cypher parameter has a value', () => {
  const supplied = new Set([...Object.keys(P), 'asOf']);
  for (const [name, q] of Object.entries(Q.DETECTIONS)) {
    for (const [, p] of q.matchAll(/\$(\w+)/g)) assert.ok(supplied.has(p), `${name} uses $${p}`);
  }
});
