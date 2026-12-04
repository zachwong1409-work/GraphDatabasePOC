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

test('review workflow: dismiss needs a reason, only the Compliance Officer establishes and submits, everything is chained', () => {
  const log = new CaseLog(join(mkdtempSync(join(tmpdir(), 'mule-')), 'c.jsonl')), aisha = userOf('aisha'), priya = userOf('priya'), huda = userOf('huda'), daniel = userOf('daniel');
  assert.throws(() => log.muleReview('NET-001', aisha, 'dismiss', 'no'), /10 characters/);
  assert.throws(() => log.muleReview('NET-001', aisha, 'file', 'ready to file'), /Compliance Officer/);
  assert.throws(() => log.muleReview('NET-001', huda, 'file', ''), /Establish suspicion first/);
  log.muleReview('NET-001', aisha, 'escalate', 'Pass-through within hours across eight accounts');
  assert.equal(log.muleState('NET-001').status, 'escalated');
  assert.throws(() => log.muleReview('NET-001', daniel, 'establish', ''), /Compliance Officer/);
  assert.throws(() => log.muleReview('NET-001', priya, 'file', ''), /Compliance Officer/, 'an approver can no longer file');
  assert.throws(() => log.muleReview('NET-001', huda, 'file', ''), /Establish suspicion first/);
  log.muleReview('NET-001', huda, 'establish', '');
  assert.equal(log.muleState('NET-001').status, 'suspicion'); assert.equal(log.muleState('NET-001').suspicionBy.id, 'huda');
  assert.throws(() => log.muleReview('NET-001', aisha, 'reopen', 'second thoughts'), /Submit the report/);
  log.muleReview('NET-001', huda, 'file', 'FINS-TEST-0001');
  const s = log.muleState('NET-001');
  assert.equal(s.status, 'filed'); assert.equal(s.filedBy.id, 'huda'); assert.equal(s.reference, 'FINS-TEST-0001'); assert.equal(s.raisedAt, log.forCase('MULE:NET-001')[0].at);
  assert.throws(() => log.muleReview('NET-001', priya, 'reopen', 'second thoughts'), /submitted/);

  // no reasonable grounds needs a documented reason, stays on file, and can be reopened
  log.muleReview('NET-002', aisha, 'escalate', 'Structuring just under the review limit');
  assert.throws(() => log.muleReview('NET-002', huda, 'no_grounds', 'short'), /at least 10/);
  log.muleReview('NET-002', huda, 'no_grounds', 'Payroll timing explains the pattern; documented in file');
  assert.equal(log.muleState('NET-002').status, 'no_grounds'); assert.match(log.muleState('NET-002').closeReason, /Payroll/);
  log.muleReview('NET-002', huda, 'reopen', 'New evidence arrived');
  assert.equal(log.muleState('NET-002').status, 'open');
  assert.deepEqual(Object.keys(log.muleSummary()).sort(), ['NET-001', 'NET-002']);
  assert.equal(log.verify().ok, true);
  assert.equal(new CaseLog(log.path).verify().ok, true, 'log reloads from disk intact');
});
