import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Demo identities. Real deployments replace this with the bank's SSO; the roles and rules stay the same.
export const USERS = [
  { id: 'aisha', name: 'Aisha Rahman', role: 'analyst' },
  { id: 'daniel', name: 'Daniel Lim', role: 'analyst' },
  { id: 'priya', name: 'Priya Nair', role: 'approver' },
  { id: 'marcus', name: 'Marcus Tan', role: 'approver' },
  { id: 'huda', name: 'Nurul Huda', role: 'compliance_officer' }
];
export const userOf = id => USERS.find(u => u.id === id) ?? null;
const DECISIONS = new Set(['approve', 'refer', 'decline']);
const err = (code, msg) => Object.assign(new Error(msg), { code });
const sha = s => createHash('sha256').update(s).digest('hex');
const who = u => ({ id: u.id, name: u.name, role: u.role });

// Append-only, hash-chained log of every case decision. Each record's hash covers the previous record's hash,
// so editing or deleting an earlier record breaks verification of everything after it.
export class CaseLog {
  constructor(path = null, clock = Date.now) {
    this.path = path; this.clock = clock; this.events = [];
    if (path && existsSync(path)) for (const line of readFileSync(path, 'utf8').split('\n')) if (line.trim()) this.events.push(JSON.parse(line));
  }
  static #digest(e) {
    const { seq, at, caseId, type, decision, final, override, by, reason, snapshot, prev } = e;
    return sha(prev + JSON.stringify({ seq, at, caseId, type, decision, final, override, by, reason, snapshot }));
  }
  #append(fields) {
    const prev = this.events.at(-1)?.hash ?? 'GENESIS';
    const e = { seq: this.events.length + 1, at: new Date(this.clock()).toISOString(), ...fields, prev };
    e.hash = CaseLog.#digest(e);
    if (this.path) { mkdirSync(dirname(this.path), { recursive: true }); appendFileSync(this.path, JSON.stringify(e) + '\n'); }
    this.events.push(e);
    return e;
  }
  verify() {
    let prev = 'GENESIS';
    for (const [i, e] of this.events.entries()) {
      if (e.seq !== i + 1 || e.prev !== prev || e.hash !== CaseLog.#digest(e)) return { ok: false, count: this.events.length, brokenAt: e.seq };
      prev = e.hash;
    }
    return { ok: true, count: this.events.length, brokenAt: null };
  }
  forCase(id) { return this.events.filter(e => e.caseId === id); }

  // current state of one case, folded from its events
  state(id) {
    let s = { status: 'open', decision: null, proposed: null, by: null, approvedBy: null, at: null, override: false, rejected: null };
    for (const e of this.forCase(id)) {
      if (e.type === 'decision') s = e.final
        ? { status: 'decided', decision: e.decision, proposed: null, by: e.by, approvedBy: null, at: e.at, override: e.override, rejected: null }
        : { status: 'pending_approval', decision: null, proposed: e.decision, by: e.by, approvedBy: null, at: e.at, override: true, rejected: null };
      else if (e.type === 'approval') s = e.decision === 'approved'
        ? { status: 'decided', decision: s.proposed, proposed: null, by: s.by, approvedBy: e.by, at: e.at, override: true, rejected: null }
        : { status: 'open', decision: null, proposed: null, by: null, approvedBy: null, at: e.at, override: false, rejected: { by: e.by, reason: e.reason, at: e.at } };
      else if (e.type === 'reopen') s = { status: 'open', decision: null, proposed: null, by: null, approvedBy: null, at: e.at, override: false, rejected: null };
    }
    return s;
  }
  summary() {
    const out = {};
    for (const id of new Set(this.events.map(e => e.caseId))) { const s = this.state(id); if (s.status !== 'open') out[id] = s; }
    return out;
  }

  // An analyst records a decision. Approving something the system did not recommend approving is an override
  // and waits for a second person.
  decide(id, user, decision, reason, snapshot) {
    if (!user) throw err(401, 'Choose who you are acting as');
    if (!DECISIONS.has(decision)) throw err(400, 'Decision must be approve, refer or decline');
    if (this.state(id).status !== 'open') throw err(409, 'This case already has a decision. Reopen it first.');
    const text = String(reason ?? '').trim().slice(0, 500);
    const override = decision === 'approve' && snapshot.recommended !== 'approve';
    if (override && text.length < 10) throw err(400, 'Overriding the recommendation needs a reason of at least 10 characters');
    return this.#append({ caseId: id, type: 'decision', decision, final: !override, override, by: who(user), reason: text, snapshot });
  }
  // A different approver confirms or rejects a proposed override.
  approve(id, user, approved, reason) {
    if (!user) throw err(401, 'Choose who you are acting as');
    const s = this.state(id);
    if (s.status !== 'pending_approval') throw err(409, 'Nothing is waiting for approval on this case');
    if (user.role !== 'approver') throw err(403, 'Only an approver can decide on an override');
    if (user.id === s.by.id) throw err(403, 'The person who proposed the override cannot approve it');
    const text = String(reason ?? '').trim().slice(0, 500);
    if (!approved && text.length < 5) throw err(400, 'Give a reason for rejecting');
    return this.#append({ caseId: id, type: 'approval', decision: approved ? 'approved' : 'rejected', final: true, override: true, by: who(user), reason: text, snapshot: null });
  }
  // Every generated summary is logged with who asked, which writer produced it and a hash of the facts it was given.
  logSummary(id, user, info) {
    if (!user) throw err(401, 'Choose who you are acting as');
    return this.#append({ caseId: id, type: 'summary', decision: null, final: true, override: false, by: who(user), reason: '', snapshot: info });
  }

  // Review cases for mule networks (caseId 'MULE:NET-001') and AML typology alerts (caseId 'AML:<alert id>'), following BNM's
  // internal STR route (BNM/RH/PD 030-14, paras 22.2.1 to 22.2.7):
  //   analyst: escalate (raises an internal STR, starts the review clock) or dismiss (reason needed)
  //   Compliance Officer: establish suspicion (starts the submission clock), or record no reasonable grounds (reason kept on file),
  //   then mark submitted (optional BNM reference). The officer has sole discretion (22.2.7), so no second person is required.
  // Events written before the Compliance Officer role existed (an approver filing an escalated case) still read the same way.
  reviewState(prefix, type, id) {
    const open = { status: 'open', by: null, at: null, reason: '', filedBy: null, raisedAt: null, suspicionAt: null, suspicionBy: null, closedAt: null, closedBy: null, closeReason: '', filedAt: null, reference: '' };
    let s = open;
    for (const e of this.forCase(prefix + id)) if (e.type === type) {
      if (e.decision === 'escalate') s = { ...open, status: 'escalated', by: e.by, at: e.at, reason: e.reason, raisedAt: e.at };
      else if (e.decision === 'dismiss') s = { ...open, status: 'dismissed', by: e.by, at: e.at, reason: e.reason };
      else if (e.decision === 'establish') s = { ...s, status: 'suspicion', suspicionAt: e.at, suspicionBy: e.by, at: e.at };
      else if (e.decision === 'no_grounds') s = { ...s, status: 'no_grounds', closedAt: e.at, closedBy: e.by, closeReason: e.reason, at: e.at };
      else if (e.decision === 'file') s = { ...s, status: 'filed', filedBy: e.by, at: e.at, filedAt: e.at, reference: e.reason };
      else if (e.decision === 'reopen') s = { ...open, at: e.at };
    }
    return s;
  }
  #review(prefix, type, id, user, action, reason, snapshot, noun) {
    if (!user) throw err(401, 'Choose who you are acting as');
    const s = this.reviewState(prefix, type, id), text = String(reason ?? '').trim().slice(0, 500), co = user.role === 'compliance_officer';
    if (action === 'escalate' || action === 'dismiss') {
      if (s.status !== 'open') throw err(409, `This ${noun} already has a decision. Reopen it first.`);
      if (text.length < 10) throw err(400, 'Give a reason of at least 10 characters');
    } else if (action === 'establish' || action === 'no_grounds') {
      if (!co) throw err(403, 'Only the Compliance Officer can decide whether there is suspicion');
      if (s.status !== 'escalated') throw err(409, `Only an ${noun} raised as an internal report can be evaluated`);
      if (action === 'no_grounds' && text.length < 10) throw err(400, 'Document why there are no reasonable grounds (at least 10 characters)');
    } else if (action === 'file') {
      if (!co) throw err(403, 'Only the Compliance Officer can mark a report as submitted');
      if (s.status !== 'suspicion') throw err(409, `Establish suspicion first. Only then can the report on this ${noun} be marked as submitted`);
    } else if (action === 'reopen') {
      if (s.status === 'open') throw err(409, `This ${noun} is already open`);
      if (s.status === 'filed') throw err(409, 'A submitted report cannot be reopened here');
      if (s.status === 'suspicion') throw err(409, 'Suspicion has been established. Submit the report instead of reopening');
      if (user.role !== 'approver' && !co && s.by.id !== user.id) throw err(403, 'Only the person who decided, an approver or the Compliance Officer can reopen');
      if (text.length < 5) throw err(400, 'Give a reason for reopening');
    } else throw err(400, 'Action must be escalate, dismiss, establish, no_grounds, file or reopen');
    return this.#append({ caseId: prefix + id, type, decision: action, final: true, override: false, by: who(user), reason: text, snapshot });
  }
  reviewSummary(prefix, type) {
    const out = {}; for (const id of new Set(this.events.filter(e => e.caseId.startsWith(prefix) && e.type === type).map(e => e.caseId.slice(prefix.length)))) out[id] = this.reviewState(prefix, type, id);
    return out;
  }
  muleState(netId) { return this.reviewState('MULE:', 'mule_review', netId); }
  muleReview(netId, user, action, reason, snapshot = null) { return this.#review('MULE:', 'mule_review', netId, user, action, reason, snapshot, 'network'); }
  muleSummary() { return this.reviewSummary('MULE:', 'mule_review'); }
  amlState(alertId) { return this.reviewState('AML:', 'aml_review', alertId); }
  amlReview(alertId, user, action, reason, snapshot = null) { return this.#review('AML:', 'aml_review', alertId, user, action, reason, snapshot, 'alert'); }
  amlSummary() { return this.reviewSummary('AML:', 'aml_review'); }

  // Cases that group several alerts. A case is a computed view and only gets a stable identity when someone first acts on it:
  // every event records the member alerts at that moment, and a later grouping that overlaps those members keeps the same case.
  caseState(id) { return this.reviewState('CASE:', 'case_review', id); }
  caseReview(id, user, action, reason, members) { return this.#review('CASE:', 'case_review', id, user, action, reason, { members: [...members] }, 'case'); }
  caseSummary() { return this.reviewSummary('CASE:', 'case_review'); }
  actedCases() {
    const out = new Map();
    for (const e of this.events) if ((e.type === 'case_review' || e.type === 'case_split') && e.snapshot?.members) {
      const id = e.caseId.slice(5), prev = out.get(id);
      out.set(id, { id, seq: prev?.seq ?? e.seq, members: new Set(e.snapshot.members) });
    }
    return [...out.values()];
  }
  // An analyst says an alert does not belong with the others. It is never grouped again (there is no undo; its own review still works).
  caseSplit(id, user, alertId, reason, members) {
    if (!user) throw err(401, 'Choose who you are acting as');
    const text = String(reason ?? '').trim().slice(0, 500);
    if (text.length < 10) throw err(400, 'Say why this alert is not related (at least 10 characters)');
    if (!members.includes(alertId)) throw err(400, 'That alert is not in this case');
    if (members.length < 3) throw err(409, 'Removing it would leave a single alert, so this is no longer a case');
    return this.#append({ caseId: 'CASE:' + id, type: 'case_split', decision: 'split', final: true, override: false, by: who(user), reason: text, snapshot: { alertId, members: [...members] } });
  }
  caseSplits() { return new Set(this.events.filter(e => e.type === 'case_split').map(e => e.snapshot.alertId)); }

  // An analyst disputes an entity-resolution merge. Recorded for audit; applied when the data is next resolved.
  flag(clusterId, user, reason) {
    if (!user) throw err(401, 'Choose who you are acting as');
    const text = String(reason ?? '').trim().slice(0, 500);
    if (text.length < 5) throw err(400, 'Say why this match looks wrong');
    return this.#append({ caseId: 'ENT:' + clusterId, type: 'resolution_flag', decision: null, final: true, override: false, by: who(user), reason: text, snapshot: null });
  }
  flaggedClusters() {
    const out = {};
    for (const e of this.events) if (e.type === 'resolution_flag') out[e.caseId.slice(4)] = { by: e.by.name, at: e.at, reason: e.reason };
    return out;
  }
  reopen(id, user, reason) {
    if (!user) throw err(401, 'Choose who you are acting as');
    const s = this.state(id);
    if (s.status === 'open') throw err(409, 'This case is already open');
    if (user.role !== 'approver' && s.by.id !== user.id) throw err(403, 'Only the person who decided, or an approver, can reopen a case');
    const text = String(reason ?? '').trim().slice(0, 500);
    if (text.length < 5) throw err(400, 'Give a reason for reopening');
    return this.#append({ caseId: id, type: 'reopen', decision: null, final: true, override: false, by: who(user), reason: text, snapshot: null });
  }
}
