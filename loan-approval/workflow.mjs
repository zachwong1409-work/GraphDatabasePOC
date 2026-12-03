import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { assessCredit, initialPolicy, normalizeApplication, normalizePolicy } from './policy.mjs';
import { baselineDate, replayDate, scenarios, scenarioSnapshot } from './fixtures.mjs';
import { graphVersion, mask } from './graph.mjs';

const clock = () => new Date().toISOString();
const encode = JSON.stringify;
const decode = JSON.parse;
export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const check = (condition, status, message) => {
  if (!condition) throw new Problem(status, message);
};
const validate = (fn, input) => {
  try { return fn(input); }
  catch (error) { throw new Problem(400, error.message); }
};
const maskedSnapshot = snapshot => {
  const copy = { ...snapshot };
  for (const field of ['mobile', 'office', 'referee']) if (copy[field]) copy[field] = mask(copy[field]);
  return copy;
};

export class Workflow {
  constructor(path, graph, { onGraphError = console.warn, now = clock } = {}) {
    this.db = new DatabaseSync(path);
    this.graph = graph;
    this.now = now;
    this.onGraphError = onGraphError;
    this.active = new Map();
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS policies (
        version INTEGER PRIMARY KEY, settings TEXT NOT NULL, published_at TEXT NOT NULL, actor TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS applications (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, known_at TEXT NOT NULL, snapshot TEXT NOT NULL,
        scenario TEXT, submitted_by TEXT NOT NULL, submission_key TEXT NOT NULL,
        current_assessment TEXT, UNIQUE(submitted_by, submission_key)
      );
      CREATE TABLE IF NOT EXISTS assessments (
        id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES applications(id),
        request_key TEXT NOT NULL, parent TEXT, kind TEXT NOT NULL, as_of TEXT NOT NULL,
        version INTEGER NOT NULL REFERENCES policies(version), graph_version TEXT NOT NULL,
        snapshot TEXT NOT NULL, result TEXT, recorded_at TEXT,
        UNIQUE(application_id, request_key)
      );
      CREATE TABLE IF NOT EXISTS reviews (
        assessment_id TEXT PRIMARY KEY REFERENCES assessments(id), reviewer TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('approve','decline')), reason TEXT NOT NULL, recorded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS application_known ON applications(known_at);
      CREATE INDEX IF NOT EXISTS assessment_history ON assessments(application_id, recorded_at);
    `);
    this.run('INSERT OR IGNORE INTO policies VALUES (1, ?, ?, ?)', encode(initialPolicy), baselineDate, 'demo:bootstrap');
  }

  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  get(sql, ...args) { return this.db.prepare(sql).get(...args); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  policy(version) {
    const row = version
      ? this.get('SELECT * FROM policies WHERE version = ?', version)
      : this.get('SELECT * FROM policies ORDER BY version DESC LIMIT 1');
    return { ...row, settings: decode(row.settings) };
  }

  policies() {
    return this.all('SELECT * FROM policies ORDER BY version DESC').map(row => ({ ...row, settings: decode(row.settings) }));
  }

  publish(actor, input) {
    const policy = validate(normalizePolicy, input);
    return this.transaction(() => {
      check(policy.currency === this.policy().settings.currency || !this.get('SELECT id FROM applications LIMIT 1'),
        409, 'The workspace currency is fixed once applications have been submitted');
      const result = this.run('INSERT INTO policies (settings, published_at, actor) VALUES (?, ?, ?)',
        encode(policy), this.now(), actor);
      return this.policy(Number(result.lastInsertRowid));
    });
  }

  app(id) {
    const row = this.get('SELECT * FROM applications WHERE id = ?', id);
    check(row, 404, 'Application not found');
    return row;
  }

  assessment(id, appId) {
    const row = this.get('SELECT * FROM assessments WHERE id = ? AND application_id = ?', id, appId);
    check(row?.result, 404, 'Assessment not found');
    return row;
  }

  displayAssessment(row) {
    return {
      id: row.id, kind: row.kind, parent: row.parent, asOf: row.as_of, recordedAt: row.recorded_at,
      policyVersion: row.version, graphVersion: row.graph_version, snapshot: maskedSnapshot(decode(row.snapshot)),
      ...decode(row.result),
      review: this.get('SELECT * FROM reviews WHERE assessment_id = ?', row.id) ?? null
    };
  }

  summary(row) {
    const current = row.current_assessment
      ? this.displayAssessment(this.assessment(row.current_assessment, row.id)) : null;
    return {
      id: row.id, name: decode(row.snapshot).name, createdAt: row.created_at, scenario: row.scenario,
      status: current?.review?.decision ?? current?.recommendation ?? 'assessment_pending',
      reason: current?.review?.reason ?? current?.reason ?? 'Assessment has not finished.',
      currentAssessment: row.current_assessment
    };
  }

  detail(id) {
    const row = this.app(id);
    const history = this.all(`SELECT * FROM assessments WHERE application_id = ? AND result IS NOT NULL
      ORDER BY rowid DESC`, id).map(entry => this.displayAssessment(entry));
    const unfinished = this.get(`SELECT id FROM assessments WHERE application_id = ? AND kind <> 'replay'
      AND result IS NULL ORDER BY rowid DESC LIMIT 1`, id);
    return { ...this.summary(row), snapshot: maskedSnapshot(decode(row.snapshot)), history, unfinished: unfinished?.id ?? null };
  }

  list(scope) {
    if (scope) return [this.summary(this.app(scope))];
    return this.all('SELECT * FROM applications ORDER BY rowid DESC').map(row => this.summary(row));
  }

  lookupRequest(appId, requestKey) {
    return this.get('SELECT * FROM assessments WHERE application_id = ? AND request_key = ?', appId, requestKey);
  }

  reserve(app, requestKey, kind, parent, source) {
    const id = randomUUID();
    const historical = kind === 'initial' && app.scenario === 'late';
    const asOf = source?.as_of ?? (kind === 'initial' ? app.known_at : this.now());
    const version = source?.version ?? (historical ? 1 : this.policy().version);
    this.run(`INSERT INTO assessments (id, application_id, request_key, parent, kind, as_of, version, graph_version, snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, app.id, requestKey, parent, kind, asOf, version, source?.graph_version ?? graphVersion, source?.snapshot ?? app.snapshot);
    return this.lookupRequest(app.id, requestKey);
  }

  async submit(actor, requestKey, input) {
    const scenario = input.scenario ?? null;
    check(scenario === null || (typeof scenario === 'string' && Object.hasOwn(scenarios, scenario)), 400, 'Unknown scenario');
    const snapshot = encode(validate(normalizeApplication, scenario ? scenarioSnapshot(scenario) : input));
    const [app, job] = this.transaction(() => {
      let existing = this.get('SELECT * FROM applications WHERE submitted_by = ? AND submission_key = ?', actor, requestKey);
      if (existing) {
        check(existing.scenario === scenario && existing.snapshot === snapshot, 409, 'Submission key already used for different data');
        return [existing, this.lookupRequest(existing.id, 'initial')];
      }
      const id = 'LA-' + randomUUID();
      const createdAt = this.now();
      this.run(`INSERT INTO applications
        (id, created_at, known_at, snapshot, scenario, submitted_by, submission_key) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id, createdAt, scenario === 'late' ? replayDate : createdAt, snapshot, scenario, actor, requestKey);
      existing = this.app(id);
      return [existing, this.reserve(existing, 'initial', 'initial', null, null)];
    });
    await this.complete(app, job);
    return this.detail(app.id);
  }

  async assess(id, requestKey, kind, target) {
    const app = this.app(id);
    const job = this.transaction(() => {
      const previous = this.lookupRequest(id, requestKey);
      if (previous) {
        check(previous.kind === kind && previous.parent === target, 409, 'Assessment key already used for another operation');
        return previous;
      }
      const source = this.assessment(target, id);
      if (kind !== 'replay') {
        check(app.current_assessment === target, 409, 'The current assessment has changed');
        const review = this.get('SELECT * FROM reviews WHERE assessment_id = ?', target);
        const outcome = decode(source.result).recommendation;
        check(outcome !== 'refer' || review, 409, 'Resolve the referral before reassessing');
        check((kind === 'retry') === (outcome === 'assessment_pending'), 409,
          'Use retry for a pending assessment and reassess for a completed assessment');
        const ongoing = this.get(`SELECT id FROM assessments WHERE application_id = ? AND parent = ?
          AND kind <> 'replay' AND result IS NULL`, id, target);
        check(!ongoing, 409, 'An assessment is already running. Retry the original request.');
      }
      return this.reserve(app, requestKey, kind, target, kind === 'reassess' ? null : source);
    });
    return this.complete(app, job);
  }

  async resume(id, assessmentId) {
    const app = this.app(id);
    const job = this.get('SELECT * FROM assessments WHERE id = ? AND application_id = ?', assessmentId, id);
    check(job && job.kind !== 'replay', 404, 'Assessment operation not found');
    return this.complete(app, job);
  }

  async complete(app, job) {
    if (job.result) return this.displayAssessment(job);
    const existing = this.active.get(job.id);
    if (existing) return existing;
    const task = this.execute(app, job).finally(() => this.active.delete(job.id));
    this.active.set(job.id, task);
    return task;
  }

  async execute(app, job) {
    const snapshot = decode(job.snapshot);
    const credit = assessCredit(snapshot, this.policy(job.version).settings);
    const graph = { status: 'skipped', checks: [], evidence: null };
    let { recommendation, reason } = credit;
    if (recommendation === 'eligible') {
      try {
        const simulated = app.scenario === 'outage' && job.kind === 'initial';
        if (!simulated && this.graph.writeApplication) {
          await this.graph.ensureSeed();
          const prior = this.all('SELECT * FROM applications WHERE known_at <= ? AND id <> ?', job.as_of, app.id);
          for (const item of prior) {
            const facts = decode(item.snapshot);
            if (facts.identity && facts.dealer) {
              await this.graph.writeApplication(item.id, facts, item.known_at, Boolean(item.scenario));
            }
          }
        }
        graph.evidence = await this.graph.evaluate({
          id: app.id, snapshot, knownAt: app.known_at, asOf: job.as_of, version: job.graph_version,
          verified: Boolean(app.scenario), mode: simulated ? 'simulate_outage' : 'live'
        });
        graph.status = 'complete';
        const count = kind => graph.evidence.paths.filter(path => path.kind === kind).length;
        graph.checks = [
          { id: 'direct_match', label: 'Verified mobile shared with a different identity', matches: count('direct_match') },
          { id: 'confirmed_chain', label: 'Extended path to a confirmed fraud case', matches: count('confirmed_chain') },
          { id: 'dealer_context', label: 'Shared dealer office contact', matches: count('dealer_context') }
        ];
        recommendation = count('confirmed_chain') ? 'refer' : 'approve';
        reason = recommendation === 'refer'
          ? 'A verified mobile links a different identity’s earlier application to a confirmed fraud case.'
          : 'All policy checks passed and the graph found no qualifying connection.';
      } catch (error) {
        this.onGraphError('Graph check ' + job.id + ': ' + error.message);
        graph.status = 'unavailable';
        graph.checks = [{ id: 'graph', label: 'Required Neo4j evidence check', status: 'unavailable' }];
        recommendation = 'assessment_pending';
        reason = 'The required Neo4j check could not complete. Retry when the service is available.';
      }
    }
    return this.transaction(() => {
      const saved = this.lookupRequest(app.id, job.request_key);
      if (saved.result) return this.displayAssessment(saved);
      this.run('UPDATE assessments SET result = ?, recorded_at = ? WHERE id = ?',
        encode({ credit, graph, recommendation, reason }), this.now(), job.id);
      if (job.kind !== 'replay') {
        this.run('UPDATE applications SET current_assessment = ? WHERE id = ? AND current_assessment IS ?',
          job.id, app.id, job.parent);
      }
      return this.displayAssessment(this.assessment(job.id, app.id));
    });
  }

  review(id, assessmentId, actor, decision, reason) {
    check(['approve', 'decline'].includes(decision), 400, 'Choose approve or decline');
    check(typeof reason === 'string' && reason.trim() && reason.length <= 1500, 400, 'A review reason is required (up to 1,500 characters)');
    return this.transaction(() => {
      const app = this.app(id);
      const assessment = this.assessment(assessmentId, id);
      check(app.current_assessment === assessmentId && decode(assessment.result).recommendation === 'refer', 409, 'Only the current referral can be resolved');
      const existing = this.get('SELECT * FROM reviews WHERE assessment_id = ?', assessmentId);
      if (existing) {
        check(existing.reviewer === actor && existing.decision === decision && existing.reason === reason.trim(), 409, 'This referral has already been resolved');
        return existing;
      }
      this.run('INSERT INTO reviews VALUES (?, ?, ?, ?, ?)', assessmentId, actor, decision, reason.trim(), this.now());
      return this.get('SELECT * FROM reviews WHERE assessment_id = ?', assessmentId);
    });
  }
}
