import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../src/gen.mjs';
import { MemoryGraph } from '../src/memory.mjs';
import { runAnalysis } from '../src/analysis.mjs';
import { addNoise } from '../src/noise.mjs';
import { FIELDS, canonValue, resolveDataset, osa } from '../src/resolve.mjs';

const clean = generate(), noisy = addNoise(clean), { ds: resolved, report, resolve } = resolveDataset(noisy);

test('clean values are fixed points of the normaliser', () => {
  for (const a of clean.apps) for (const f of FIELDS) assert.equal(canonValue(f, a[f].value), a[f].value, f + ' ' + a[f].value);
});

test('the noise is real: many identifiers are written differently', () => {
  const changed = noisy.apps.reduce((n, a) => n + FIELDS.filter(f => a[f].value !== a[f].truth.split(':').slice(1).join(':')).length, 0);
  assert.ok(changed > 1500, 'only ' + changed + ' messy values');
});

test('resolution recovers every original identifier with no wrong merges', () => {
  let wrong = 0;
  for (const [i, a] of resolved.apps.entries()) for (const f of FIELDS) if (a[f].id !== clean.apps[i][f].id) wrong++;
  assert.equal(wrong, 0, wrong + ' identifiers resolved to the wrong entity');
  for (const f of FIELDS) assert.equal(new Set(resolved.apps.map(a => a[f].id)).size, new Set(clean.apps.map(a => a[f].id)).size, f + ': merged or split entities');
});

test('merges are reported with variants and a confidence, lowest confidence first', () => {
  assert.ok(report.clusters.length > 300);
  assert.ok(report.clusters.some(c => c.method === 'fuzzy') && report.clusters.some(c => c.method === 'normalised'));
  for (const c of report.clusters) { assert.ok(c.variants.length > 1 && c.confidence >= 0.9 && c.confidence <= 1); }
  for (let i = 1; i < report.clusters.length; i++) assert.ok(report.clusters[i].confidence >= report.clusters[i - 1].confidence);
});

test('numbers are a hard block: different house or company numbers never merge', () => {
  const mk = (id, address, employer) => ({ id, address: { value: address }, employer: { value: employer }, phone: { value: '0123456789' }, device: { value: 'DV-AAAAAA11' }, bank: { value: 'MY0000000001' } });
  const r = resolveDataset({ apps: [mk('1', '12 Jalan Setia 3, Klang 4', 'Orion Trading 12 Sdn Bhd'), mk('2', '13 Jalan Setia 3, Klang 4', 'Orion Trading 13 Sdn Bhd')] });
  assert.equal(new Set(r.ds.apps.map(a => a.address.id)).size, 2);
  assert.equal(new Set(r.ds.apps.map(a => a.employer.id)).size, 2);
  assert.equal(osa('Perdana', 'Perdnaa'), 1);
});

test('a new application typed messily lands on the existing identifier', () => {
  const a = clean.apps[100], p = a.phone.value;
  const m = resolve('phone', '+60 ' + p.slice(1, 3) + '-' + p.slice(3, 6) + ' ' + p.slice(6));
  assert.equal(m.entity.id, a.phone.id); assert.equal(m.matched, true); assert.equal(m.method, 'normalised');
  assert.equal(resolve('device', clean.apps[5].device.value.toLowerCase()).entity.id, clean.apps[5].device.id);
  assert.equal(resolve('phone', '0199999999').matched, false);
});

test('graph results on resolved messy data equal the clean baseline', async () => {
  const [g1, g2] = await Promise.all([new MemoryGraph().load(clean), new MemoryGraph().load(resolved)]);
  const [a, b] = [await runAnalysis(g1, clean), await runAnalysis(g2, resolved)];
  assert.deepEqual(b.backtest, a.backtest);
  assert.equal(b.rings.length, a.rings.length);
});

test('without resolution the same messy data breaks the graph (why this step exists)', async () => {
  const g = await new MemoryGraph().load(noisy), out = await runAnalysis(g, noisy), base = await runAnalysis(await new MemoryGraph().load(clean), clean);
  assert.ok(out.backtest.caughtByGraph < base.backtest.caughtByGraph, `caught ${out.backtest.caughtByGraph} vs ${base.backtest.caughtByGraph}`);
});
