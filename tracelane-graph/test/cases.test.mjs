import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CaseLog, userOf } from '../src/cases.mjs';

const aisha = userOf('aisha'), daniel = userOf('daniel'), priya = userOf('priya'), marcus = userOf('marcus');
const snap = recommended => ({ recommended, score: 80, reviewAt: 55, ruleDecision: 'approve', parts: [], story: null, asOf: 'x', nearestFraudHops: 1, cluster: {}, checks: [] });

test('following the recommendation is final straight away', () => {
  const log = new CaseLog();
  log.decide('A1', aisha, 'decline', '', snap('refer'));
  assert.equal(log.state('A1').status, 'decided');
  assert.equal(log.state('A1').decision, 'decline');
});

test('approving against the recommendation is an override and needs a different approver', () => {
  const log = new CaseLog();
  assert.throws(() => log.decide('A2', aisha, 'approve', 'ok', snap('refer')), e => e.code === 400, 'reason is required');
  log.decide('A2', aisha, 'approve', 'Applicant verified the shared device in person', snap('refer'));
  assert.equal(log.state('A2').status, 'pending_approval');
  assert.throws(() => log.approve('A2', daniel, true, ''), e => e.code === 403, 'an analyst cannot approve');
  assert.throws(() => log.approve('A2', aisha, true, ''), e => e.code === 403, 'proposer cannot approve');
  log.approve('A2', priya, true, '');
  const s = log.state('A2');
  assert.equal(s.status, 'decided'); assert.equal(s.decision, 'approve'); assert.equal(s.approvedBy.id, 'priya'); assert.equal(s.by.id, 'aisha');
});

test('a proposing approver still needs a second approver', () => {
  const log = new CaseLog();
  log.decide('A3', priya, 'approve', 'Documents checked at branch', snap('decline'));
  assert.throws(() => log.approve('A3', priya, true, ''), e => e.code === 403);
  log.approve('A3', marcus, true, '');
  assert.equal(log.state('A3').status, 'decided');
});

test('rejecting an override returns the case to open and needs a reason', () => {
  const log = new CaseLog();
  log.decide('A4', aisha, 'approve', 'Customer is a long-standing client', snap('refer'));
  assert.throws(() => log.approve('A4', priya, false, ''), e => e.code === 400);
  log.approve('A4', priya, false, 'Device link not explained');
  const s = log.state('A4');
  assert.equal(s.status, 'open'); assert.equal(s.rejected.by.id, 'priya');
});

test('a decided case cannot be decided again until reopened, and reopening is restricted and logged', () => {
  const log = new CaseLog();
  log.decide('A5', aisha, 'refer', '', snap('refer'));
  assert.throws(() => log.decide('A5', aisha, 'decline', '', snap('refer')), e => e.code === 409);
  assert.throws(() => log.reopen('A5', daniel, 'changed my mind'), e => e.code === 403, 'another analyst cannot reopen');
  assert.throws(() => log.reopen('A5', aisha, 'x'), e => e.code === 400);
  log.reopen('A5', aisha, 'New information received');
  assert.equal(log.state('A5').status, 'open');
  assert.equal(log.forCase('A5').length, 2);
});

test('no identity, no action', () => {
  const log = new CaseLog();
  assert.throws(() => log.decide('A6', null, 'refer', '', snap('refer')), e => e.code === 401);
});

test('the log is hash-chained: editing an earlier record is detected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tl-cases-')), path = join(dir, 'cases.jsonl');
  const log = new CaseLog(path);
  log.decide('B1', aisha, 'decline', 'Linked to confirmed fraud', snap('refer'));
  log.decide('B2', daniel, 'refer', '', snap('refer'));
  log.decide('B3', aisha, 'decline', '', snap('refer'));
  assert.deepEqual(log.verify(), { ok: true, count: 3, brokenAt: null });
  assert.equal(new CaseLog(path).verify().ok, true, 'a reloaded log still verifies');
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  const tampered = JSON.parse(lines[1]); tampered.decision = 'approve'; lines[1] = JSON.stringify(tampered);
  writeFileSync(path, lines.join('\n') + '\n');
  assert.deepEqual(new CaseLog(path).verify(), { ok: false, count: 3, brokenAt: 2 });
  writeFileSync(path, [lines[0], lines[2]].join('\n') + '\n');
  assert.equal(new CaseLog(path).verify().ok, false, 'deleting a record is detected too');
});
