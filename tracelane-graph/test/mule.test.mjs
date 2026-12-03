import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateMule, analyseMule, mulefacts, narrateMule, strDraft, PARAMS } from '../src/mule.mjs';
import { groundingCheck } from '../src/narrative.mjs';
import { CaseLog, userOf } from '../src/cases.mjs';

const ASOF = '2025-07-15T00:00:00.000Z', data = generateMule(ASOF), res = analyseMule(data);
const truthOf = id => data.accounts.find(a => a.id === id).truth;

test('data is deterministic', () => {
  assert.deepEqual(generateMule(ASOF).txns.slice(0, 20), data.txns.slice(0, 20));
});

test('every planted mule account is alerted and no decoy or ordinary account is', () => {
  const alerted = data.accounts.filter(a => res.scoreOf(a.id) >= PARAMS.alertAt);
  const planted = data.accounts.filter(a => a.truth && a.truth !== 'decoy');
  assert.equal(alerted.filter(a => a.truth && a.truth !== 'decoy').length, planted.length);
  assert.deepEqual(alerted.filter(a => !a.truth || a.truth === 'decoy').map(a => a.id), []);
});

test('look-alikes score below the alert line: payroll, busy merchant, family remittance', () => {
  for (const a of data.accounts.filter(x => x.truth === 'decoy')) assert.ok(res.scoreOf(a.id) < PARAMS.alertAt, a.holder + ' scored ' + res.scoreOf(a.id));
});

test('related alerts become one case per ring, not one per account', () => {
  assert.equal(res.nets.length, 3);
  const a = res.nets.find(n => n.truthLabels.includes('ring-A'));
  assert.equal(a.size, 8); assert.deepEqual(a.truthLabels, ['ring-A']);
  for (const n of res.nets) assert.equal(n.truthLabels.length, 1, 'a case must not mix rings');
});

test('a family sharing a phone is not a network on its own', () => {
  assert.ok(!res.nets.some(n => n.accounts.some(x => truthOf(x.id) === null)));
});

test('money totals in a network are internally consistent', () => {
  for (const n of res.nets) {
    assert.ok(n.outboundTotal <= n.inboundTotal * 1.02 + 1, n.id);
    assert.equal(n.retainedTotal, Math.max(0, n.inboundTotal - n.outboundTotal));
    assert.ok(n.accounts.every(a => a.signals.length > 0));
  }
});

test('draft report is grounded, states no intent, and an invented figure is rejected', async () => {
  const f = mulefacts(res.nets[0], ASOF), out = await narrateMule(f);
  assert.equal(out.provider, 'template'); assert.equal(out.grounding.ok, true, out.grounding.unsupported.join());
  assert.match(out.text, /Not filed/); assert.match(out.text, /does not conclude intent/);
  assert.equal(groundingCheck(out.text + ' MYR 987,654', f).ok, false);
  const bad = await narrateMule(f, { generate: async () => `Network ${f.id} moved MYR 987,654 through ACC-9999 and the owners are criminals ${'x'.repeat(80)}` });
  assert.match(bad.provider, /rejected/); assert.equal(bad.text, strDraft(f));
});

test('review workflow: dismiss needs a reason, filing needs a different approver, everything is chained', () => {
  const log = new CaseLog(join(mkdtempSync(join(tmpdir(), 'mule-')), 'c.jsonl')), aisha = userOf('aisha'), priya = userOf('priya'), marcus = userOf('marcus'), daniel = userOf('daniel');
  assert.throws(() => log.muleReview('NET-001', aisha, 'dismiss', 'no'), /10 characters/);
  assert.throws(() => log.muleReview('NET-001', aisha, 'file', 'ready to file'), /escalated/);
  log.muleReview('NET-001', aisha, 'escalate', 'Pass-through within hours across eight accounts');
  assert.equal(log.muleState('NET-001').status, 'escalated');
  assert.throws(() => log.muleReview('NET-001', daniel, 'file', ''), /approver/);
  log.muleReview('NET-001', priya, 'file', '');
  assert.equal(log.muleState('NET-001').status, 'filed'); assert.equal(log.muleState('NET-001').filedBy.id, 'priya');
  assert.throws(() => log.muleReview('NET-001', marcus, 'reopen', 'second thoughts'), /filed/);

  log.muleReview('NET-002', priya, 'escalate', 'Structuring just under the review limit');
  assert.throws(() => log.muleReview('NET-002', priya, 'file', ''), /cannot also approve/);
  log.muleReview('NET-002', marcus, 'file', '');
  assert.deepEqual(Object.keys(log.muleSummary()).sort(), ['NET-001', 'NET-002']);
  assert.equal(log.verify().ok, true);
  assert.equal(new CaseLog(log.path).verify().ok, true, 'log reloads from disk intact');
});
