// The AML pages reading from Aura, tested against a stub client that answers each query from the in-memory engine.
// This proves the plumbing (engine contract, 503 on timeout, no silent fallback). It does not run any Cypher: the live check does that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate } from '../src/aml/gen.mjs';
import { MemoryGraph } from '../src/aml/memory.mjs';
import { runDetection, P } from '../src/aml/detect.mjs';
import { buildKeys } from '../src/aml/consolidate.mjs';
import { AML_DETECTIONS, AML_HIGH_RISK } from '../src/aml/aura.mjs';
import { AuraEngine, Aq } from '../src/aml/aura-engine.mjs';
import { createApp } from '../src/server.mjs';

const ds = generate(), mem = await new MemoryGraph().load(ds), memAlerts = await runDetection(mem, ds.asOf);
const raw = await mem.detections(ds.asOf);

function stub({ timeoutOn = null, wrongCount = false } = {}) {
  const log = [];
  return {
    log,
    async verifyDataset(d) { return { ok: !wrongCount, found: { customers: 1, accounts: 1, transfers: 1 }, expected: { customers: d.customers.length, accounts: d.accounts.length, transfers: d.transfers.length } }; },
    async read(q, p) {
      log.push(q);
      if (timeoutOn && q === timeoutOn) return { timedOut: true };
      for (const [k, dq] of Object.entries(AML_DETECTIONS)) if (q === dq) return { rows: structuredClone(raw[k]) };
      if (q === AML_HIGH_RISK) return { rows: (await mem.highRisk(p.ids)).map(id => ({ id })) };
      if (q === Aq.ownerIds) return { rows: p.ids.map(id => ({ id, owner: mem.accounts.get(id)?.customerId })).filter(r => r.owner) };
      if (q === Aq.ownersByAccount) return { rows: p.ids.map(id => ({ id, name: mem.customers.get(mem.accounts.get(id)?.customerId)?.name })).filter(r => r.name) };
      if (q === Aq.names) return { rows: p.ids.map(id => ({ id, name: mem.customers.get(id)?.name })).filter(r => r.name) };
      if (q === Aq.edges) return { rows: p.ids.map(i => mem.tById.get(i)).filter(Boolean).map(t => ({ id: t.id, source: t.from, target: t.to, amount: t.amount, at: t.at })) };
      if (q === Aq.nodes) return { rows: p.ids.map(i => { const a = mem.accounts.get(i), c = mem.customers.get(a.customerId); return { id: i, kind: a.kind, openedAt: a.openedAt, owner: c?.name ?? null, risk: c?.risk ?? null, pep: c?.pep ?? null, country: c?.country ?? null }; }) };
      if (q === Aq.customers) return { rows: p.ids.map(i => { const c = mem.customers.get(i); return c && { id: i, name: c.name, type: c.type, risk: c.risk, pep: c.pep, country: c.country }; }).filter(Boolean) };
      if (q === Aq.keys || q === Aq.hubs) {
        const k = buildKeys(mem.rawAlerts(), mem.consolidationContext(p.asOf));
        if (q === Aq.keys) return { rows: [...k.keysOf].flatMap(([alert, keys]) => [...keys].map(key => ({ alert, key, ...k.label.get(key) }))) };
        return { rows: [...k.dropped].map(([key, ids]) => ({ ...k.label.get(key), alerts: [...ids] })) };
      }
      throw new Error('stub: unexpected query ' + q.slice(0, 60));
    }
  };
}

test('AuraEngine gives the same alerts, list, detail and grouping keys as the in-memory engine', async () => {
  const client = stub(), eng = new AuraEngine(client), alerts = await runDetection(eng, ds.asOf);
  assert.equal(alerts.length, memAlerts.length);
  assert.deepEqual(alerts.map(a => a.id).sort(), memAlerts.map(a => a.id).sort());
  const strip = l => l.map(({ status, firstDetectedAt, lastDetectedAt, ...a }) => a);
  assert.deepEqual(strip(await eng.listAlerts()), strip(await mem.listAlerts()));
  for (const a of alerts) {
    const x = await eng.alert(a.id), y = await mem.alert(a.id);
    assert.deepEqual({ ...x, alert: undefined, decisions: undefined }, { ...y, alert: undefined, decisions: undefined }, a.id);
  }
  const k1 = await eng.buildKeys(eng.rawAlerts(), ds.asOf), k0 = buildKeys(mem.rawAlerts(), mem.consolidationContext(ds.asOf));
  assert.deepEqual([...k1.keysOf].map(([a, s]) => [a, [...s].sort()]).sort(), [...k0.keysOf].map(([a, s]) => [a, [...s].sort()]).sort());
  assert.ok(client.log.every(q => !/\b(CREATE|MERGE|DELETE|SET|REMOVE)\b/.test(q)), 'read only');
});

test('a query that times out is an error (503), not a typology that quietly found nothing', async () => {
  const eng = new AuraEngine(stub({ timeoutOn: AML_DETECTIONS.mule }));
  await assert.rejects(runDetection(eng, ds.asOf), e => e.code === 503 && /mule/.test(e.message));
});

async function serve(client) {
  const app = await createApp({ forceMemory: true, quiet: true, amlEngine: 'neo4j', amlScale: 1, amlClient: client, casesPath: join(mkdtempSync(join(tmpdir(), 'cases-')), 'c.jsonl') });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  return { app, base: 'http://127.0.0.1:' + app.server.address().port };
}

test('server in aura mode: pages answer from the Aura engine and say so', async () => {
  const { app, base } = await serve(stub()), call = p => fetch(base + p, { headers: { 'x-user': 'aisha' } });
  try {
    const j = await (await call('/api/aml')).json();
    assert.equal(j.engine, 'neo4j'); assert.equal(j.alerts.length, 19); assert.equal(j.score.found, 19);
    const c = await (await call('/api/aml/cases')).json();
    assert.equal(c.engine, 'neo4j'); assert.ok(c.cases.length >= 1);
    const d = await call('/api/aml/' + encodeURIComponent(j.alerts[0].id)); assert.equal(d.status, 200);
  } finally { await new Promise(r => app.server.close(r)); }
});

test('server in aura mode: a different dataset or an unreachable Aura is a 503 with a reason, never memory data', async () => {
  const { app, base } = await serve(stub({ wrongCount: true }));
  try {
    const r = await fetch(base + '/api/aml', { headers: { 'x-user': 'aisha' } });
    assert.equal(r.status, 503); assert.match((await r.json()).error, /does not match/);
  } finally { await new Promise(r => app.server.close(r)); }
  const t = await serve(stub({ timeoutOn: AML_DETECTIONS.cycle }));
  try { assert.equal((await fetch(t.base + '/api/aml', { headers: { 'x-user': 'aisha' } })).status, 503); } finally { await new Promise(r => t.app.server.close(r)); }
});
