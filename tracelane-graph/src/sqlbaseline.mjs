// The same "how close is this applicant to confirmed fraud?" question, asked of a relational database
// (SQLite, in process). It exists to make the comparison honest, not to lose it.
import { DatabaseSync } from 'node:sqlite';
import { HUB_LIMIT, MAX_FRAUD_HOPS } from './decision.mjs';

export const SQL_TEXT = `
WITH RECURSIVE walk(app, hops, weak, trail) AS (
  SELECT :id, 0, 0, ',' || :id || ','
  UNION ALL
  SELECT l2.app_id, w.hops + 1,
         w.weak + (l1.rel IN ('LIVES_AT', 'WORKS_AT')),
         w.trail || l2.app_id || ','
  FROM walk w
  JOIN link   l1 ON l1.app_id = w.app
  JOIN entity e  ON e.id = l1.entity_id AND (e.strong = 1 OR e.degree <= :hub)
  JOIN link   l2 ON l2.entity_id = l1.entity_id AND l2.app_id <> l1.app_id
  JOIN app    a2 ON a2.id = l2.app_id AND a2.submitted_at <= :asof
  WHERE w.hops < ${MAX_FRAUD_HOPS}
    AND instr(w.trail, ',' || l2.app_id || ',') = 0
)
SELECT f.id AS fraud_id, MIN(w.hops) AS hops
FROM walk w JOIN app f ON f.id = w.app
WHERE w.hops > 0 AND f.fraud = 1 AND f.confirmed_at <= :asof
GROUP BY f.id
ORDER BY hops, fraud_id`.trim();

const FIELDS = { phone: 'USES_PHONE', device: 'USES_DEVICE', bank: 'PAYS_FROM', address: 'LIVES_AT', employer: 'WORKS_AT' };
const STRONG = new Set(['phone', 'device', 'bank']);

export class SqlBaseline {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(`CREATE TABLE app (id TEXT PRIMARY KEY, submitted_at TEXT, fraud INTEGER, confirmed_at TEXT);
      CREATE TABLE entity (id TEXT PRIMARY KEY, strong INTEGER, degree INTEGER DEFAULT 0);
      CREATE TABLE link (app_id TEXT, entity_id TEXT, rel TEXT);
      CREATE INDEX link_app ON link(app_id); CREATE INDEX link_entity ON link(entity_id);`);
    this.insApp = this.db.prepare('INSERT OR REPLACE INTO app VALUES (?,?,?,?)');
    this.insEnt = this.db.prepare('INSERT OR IGNORE INTO entity (id, strong) VALUES (?,?)');
    this.insLink = this.db.prepare('INSERT INTO link VALUES (?,?,?)');
    this.degree = this.db.prepare('UPDATE entity SET degree = (SELECT COUNT(*) FROM link WHERE entity_id = entity.id) WHERE id = ?');
    this.q = this.db.prepare(SQL_TEXT);
  }
  add(a) {
    this.insApp.run(a.id, a.submittedAt, a.fraud ? 1 : 0, a.fraudConfirmedAt ?? null);
    for (const [field, rel] of Object.entries(FIELDS)) {
      this.insEnt.run(a[field].id, STRONG.has(field) ? 1 : 0);
      this.insLink.run(a.id, a[field].id, rel);
      this.degree.run(a[field].id);
    }
  }
  load(ds) { this.db.exec('BEGIN'); for (const a of ds.apps) this.add(a); this.db.exec('COMMIT'); this.db.exec('UPDATE entity SET degree = (SELECT COUNT(*) FROM link WHERE entity_id = entity.id)'); return this; }
  removeLive(ids) {
    for (const id of ids) {
      const ents = this.db.prepare('SELECT entity_id FROM link WHERE app_id = ?').all(id).map(r => r.entity_id);
      this.db.prepare('DELETE FROM link WHERE app_id = ?').run(id); this.db.prepare('DELETE FROM app WHERE id = ?').run(id);
      for (const e of ents) this.degree.run(e);
    }
  }
  fraudWithin(id, asOf) {
    const t0 = performance.now();
    const rows = this.q.all({ id, asof: asOf, hub: HUB_LIMIT });
    return { ms: performance.now() - t0, found: rows.map(r => ({ id: r.fraud_id, hops: r.hops })) };
  }
}
