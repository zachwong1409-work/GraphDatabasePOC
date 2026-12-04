// The AML data in Neo4j Aura, kept under its own labels (Aml...) so it can never collide with, or be cleared by, the loan graph
// (which clears only LoanApp, Phone, Device, BankAccount, Address, Employer and Dealership).
//
//   (:AmlCustomer)-[:AML_OWNS]->(:AmlAccount)-[:AML_SENT {id, amount, at}]->(:AmlAccount)
//   (:AmlCustomer)-[:AML_HOLDS {pct, since}]->(:AmlCustomer)      (:AmlCustomer)-[:AML_HAS_IDENTIFIER {since}]->(:AmlIdentifier)
//   (:AmlAlert)-[:AML_INVOLVES]->(:AmlCustomer)                   (:AmlAlert)-[:AML_SUBJECT]->(:AmlAccount)
// Cash deposits are AML_SENT from the one (:AmlAccount {kind:'cash'}) node. `at` and `since` are epoch milliseconds.
// What runs here: loading, and the traversal that finds the strong links between alerts. The seven typology detections still run in memory.
import { involved, C } from './consolidate.mjs';
import * as Q from './cypher.mjs';
import { P } from './detect.mjs';

export const AML_LABELS = ['AmlCustomer', 'AmlAccount', 'AmlIdentifier', 'AmlListed', 'AmlAlert'];
// AuraDB Free ceilings, inferred from the console's percentages (25,341 nodes = 13%, 34,300 relationships = 9%). Check the console.
export const FREE_LIMITS = { nodes: 200000, relationships: 400000 };
export const MAX_SHARE = 0.6;

export const SCHEMA = [
  ...AML_LABELS.map(l => `CREATE CONSTRAINT ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) REQUIRE n.id IS UNIQUE`),
  'CREATE INDEX aml_sent_at IF NOT EXISTS FOR ()-[t:AML_SENT]-() ON (t.at)',
  'CREATE INDEX aml_customer_namekey IF NOT EXISTS FOR (c:AmlCustomer) ON (c.nameKey)'
];
const LOAD = {
  customers: `UNWIND $rows AS r MERGE (c:AmlCustomer {id: r.id}) SET c.name = r.name, c.country = r.country, c.risk = r.risk, c.pep = r.pep, c.type = r.type, c.nameKey = r.nameKey`,
  accounts: `UNWIND $rows AS r MERGE (a:AmlAccount {id: r.id}) SET a.kind = r.kind, a.openedAt = r.openedAt WITH a, r WHERE r.customerId IS NOT NULL MATCH (c:AmlCustomer {id: r.customerId}) MERGE (c)-[:AML_OWNS]->(a)`,
  listed: `UNWIND $rows AS r MERGE (l:AmlListed {id: r.id}) SET l.name = r.name, l.nameKey = r.nameKey, l.list = r.list, l.country = r.country, l.listedAt = r.listedAt`,
  identifiers: `UNWIND $rows AS r MERGE (i:AmlIdentifier {id: r.id}) SET i.kind = r.kind, i.value = r.value WITH i, r MATCH (c:AmlCustomer {id: r.customerId}) CREATE (c)-[:AML_HAS_IDENTIFIER {since: r.since}]->(i)`,
  holdings: `UNWIND $rows AS r MATCH (a:AmlCustomer {id: r.from}) MATCH (b:AmlCustomer {id: r.to}) CREATE (a)-[:AML_HOLDS {pct: r.pct, since: r.since}]->(b)`,
  transfers: `UNWIND $rows AS r MATCH (s:AmlAccount {id: r.from}) MATCH (d:AmlAccount {id: r.to}) CREATE (s)-[:AML_SENT {id: r.id, amount: r.amount, at: r.at}]->(d)`,
  alerts: `UNWIND $rows AS r MERGE (al:AmlAlert {id: r.id}) SET al.typology = r.typology, al.score = r.score`,
  alertCustomers: `UNWIND $rows AS r MATCH (al:AmlAlert {id: r.id}) UNWIND r.customers AS cid MATCH (c:AmlCustomer {id: cid}) MERGE (al)-[:AML_INVOLVES]->(c)`,
  alertSubjects: `UNWIND $rows AS r MATCH (al:AmlAlert {id: r.id}) UNWIND r.subjects AS aid MATCH (a:AmlAccount {id: aid}) MERGE (al)-[:AML_SUBJECT]->(a)`
};
const CLEAR = `MATCH (n) WHERE ${AML_LABELS.map(l => 'n:' + l).join(' OR ')} WITH n LIMIT 2000 DETACH DELETE n RETURN count(*) AS c`;

// Strong links between alerts, found by walking the graph: customers and subject accounts the alerts involve, and the phones and
// devices those customers use (unless more than $hubUsers customers use one). Same rules, same output as consolidate.buildKeys.
export const GROUPING_KEYS = `
MATCH (al:AmlAlert)-[:AML_INVOLVES]->(c:AmlCustomer)
RETURN al.id AS alert, 'C:' + c.id AS key, 'customer' AS kind, c.name AS text
UNION
MATCH (al:AmlAlert)-[:AML_SUBJECT]->(a:AmlAccount)
RETURN al.id AS alert, 'A:' + a.id AS key, 'account' AS kind, a.id AS text
UNION
MATCH (i:AmlIdentifier)<-[h:AML_HAS_IDENTIFIER]-(u:AmlCustomer) WHERE i.kind IN ['phone', 'device'] AND h.since <= $asOf
WITH i, count(DISTINCT u) AS users WHERE users <= $hubUsers
MATCH (i)<-[h2:AML_HAS_IDENTIFIER]-(:AmlCustomer)<-[:AML_INVOLVES]-(al:AmlAlert) WHERE h2.since <= $asOf
RETURN al.id AS alert, 'I:' + i.id AS key, i.kind AS kind, i.kind + ' •••• ' + right(toString(i.value), 4) AS text`.trim();
export const GROUPING_HUBS = `
MATCH (i:AmlIdentifier)<-[h:AML_HAS_IDENTIFIER]-(u:AmlCustomer) WHERE i.kind IN ['phone', 'device'] AND h.since <= $asOf
WITH i, count(DISTINCT u) AS users WHERE users > $hubUsers
MATCH (i)<-[h2:AML_HAS_IDENTIFIER]-(:AmlCustomer)<-[:AML_INVOLVES]-(al:AmlAlert) WHERE h2.since <= $asOf
RETURN 'I:' + i.id AS key, i.kind AS kind, i.kind + ' •••• ' + right(toString(i.value), 4) AS text, collect(DISTINCT al.id) AS alerts`.trim();

// The seven typology queries in cypher.mjs were written for the old Customer/Account labels. These are the same queries with the Aml
// labels and relationship names, derived mechanically so the two cannot drift apart. Read-only.
export const toAml = q => q.replace(/:(Customer|Account|Listed|Identifier)\b/g, ':Aml$1').replace(/:(SENT|HOLDS|HAS_IDENTIFIER|OWNS)\b/g, ':AML_$1');
export const AML_DETECTIONS = Object.fromEntries(Object.entries(Q.DETECTIONS).map(([k, q]) => [k, toAml(q)]));
export const AML_HIGH_RISK = toAml(Q.HIGH_RISK);

const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** What loading a dataset would add, counted without connecting to anything. */
export function estimate(ds) {
  const ident = new Set(ds.identifiers.map(i => i.id));
  const nodes = { customers: ds.customers.length, accounts: ds.accounts.length, identifiers: ident.size, listed: ds.listed.length };
  const relationships = { owns: ds.accounts.filter(a => a.customerId).length, sent: ds.transfers.length, hasIdentifier: ds.identifiers.length, holds: ds.holdings.length };
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
  return { nodes, relationships, totalNodes: sum(nodes), totalRelationships: sum(relationships) };
}
/** Refuses a load that would take Aura past MAX_SHARE of the Free ceilings, counting everything already there except old AML data. */
export function checkRoom(est, current, { limits = FREE_LIMITS, share = MAX_SHARE, alertsAllowance = { nodes: 200, relationships: 2000 } } = {}) {
  const nodes = current.otherNodes + est.totalNodes + alertsAllowance.nodes, rels = current.otherRelationships + est.totalRelationships + alertsAllowance.relationships;
  const out = { nodes, relationships: rels, nodeShare: nodes / limits.nodes, relationshipShare: rels / limits.relationships, ok: nodes <= limits.nodes * share && rels <= limits.relationships * share };
  return out;
}

export class AmlAura {
  constructor(graph) { this.g = graph; }
  run(q, p) { return this.g.run(q, p); }
  /** A read-only query with a server-side time limit. Resolves { rows } or { timedOut: true }. */
  async read(q, p = {}, timeoutMs = 120000) {
    const session = this.g.driver.session({ database: this.g.database, defaultAccessMode: 'READ' });
    try { const r = await session.run(q, p, { timeout: timeoutMs }); return { rows: r.records.map(x => this.g.plain(x.toObject())) }; }
    catch (e) { if (/timed out|TransactionTimedOut|terminated/i.test(String(e.code) + e.message)) return { timedOut: true }; throw e; }
    finally { await session.close(); }
  }
  /** The engine contract runDetection expects, answered by Neo4j. Nothing is written (upsertAlerts does nothing). Records timings and time-outs. */
  detectionEngine({ timeoutMs = 120000, only = null } = {}) {
    const self = this, report = {};
    return { report, kind: 'neo4j',
      async detections(asOf) {
        const out = {};
        for (const [typology, q] of Object.entries(AML_DETECTIONS)) {
          if (only && !only.includes(typology)) continue;
          const t0 = performance.now(), r = await self.read(q, { ...P, asOf }, timeoutMs);
          report[typology] = { ms: Math.round(performance.now() - t0), timedOut: !!r.timedOut, rows: r.rows?.length ?? null };
          if (!r.timedOut) out[typology] = r.rows;
        }
        return out;
      },
      async highRisk(ids) { return ids.length ? (await self.read(AML_HIGH_RISK, { ids }, timeoutMs)).rows.map(r => r.id) : []; },
      async upsertAlerts() {} };
  }
  /** Does Aura hold the dataset this app was started to expect? Read-only. A different size means a different scale or a stale load. */
  async verifyDataset(ds) {
    const one = async q => (await this.read(q, {}, 30000)).rows?.[0]?.c ?? null;
    const found = { customers: await one('MATCH (n:AmlCustomer) RETURN count(n) AS c'), accounts: await one('MATCH (n:AmlAccount) RETURN count(n) AS c'), transfers: await one('MATCH ()-[r:AML_SENT]->() RETURN count(r) AS c') };
    const expected = { customers: ds.customers.length, accounts: ds.accounts.length, transfers: ds.transfers.length };
    return { ok: found.customers === expected.customers && found.accounts === expected.accounts && found.transfers === expected.transfers, found, expected };
  }
  /** Everything in the database, and how much of it is AML data. Read-only. */
  async counts() {
    const [n] = await this.run('MATCH (n) RETURN count(n) AS c'), [r] = await this.run('MATCH ()-[r]->() RETURN count(r) AS c');
    const where = AML_LABELS.map(l => 'n:' + l).join(' OR ');
    const [an] = await this.run(`MATCH (n) WHERE ${where} RETURN count(n) AS c`), [ar] = await this.run(`MATCH (a)-[r]->(b) WHERE (${AML_LABELS.map(l => 'a:' + l).join(' OR ')}) RETURN count(r) AS c`);
    return { nodes: n.c, relationships: r.c, amlNodes: an.c, amlRelationships: ar.c, otherNodes: n.c - an.c, otherRelationships: r.c - ar.c };
  }
  async load(ds, onProgress = () => {}) {
    for (const s of SCHEMA) await this.run(s);
    onProgress('Clearing previous AML data (AML labels only)');
    for (;;) { const [{ c }] = await this.run(CLEAR); if (!c) break; }
    const steps = [['customers', ds.customers, 1000], ['accounts', ds.accounts, 1000], ['listed', ds.listed, 1000], ['identifiers', ds.identifiers, 1000], ['holdings', ds.holdings, 1000], ['transfers', ds.transfers, 2000]];
    for (const [name, rows, size] of steps) {
      let done = 0; onProgress(`Loading ${rows.length} ${name}`);
      for (const part of chunks(rows, size)) { await this.run(LOAD[name], { rows: part }); done += part.length; if (rows.length > 5000 && done % 20000 < size) onProgress(`  ${done} / ${rows.length} ${name}`); }
    }
    return this;
  }
  /** Writes the alerts found in memory, with the customers and subject accounts each involves, so the grouping can walk the graph. */
  async loadAlerts(alerts, ctx, params = C) {
    const rows = alerts.map(a => { const v = involved(a, ctx, params); return { id: a.id, typology: a.typology, score: a.score, customers: v.customers, subjects: v.subjects }; });
    for (const part of chunks(rows, 100)) for (const q of [LOAD.alerts, LOAD.alertCustomers, LOAD.alertSubjects]) await this.run(q, { rows: part });
    return rows.length;
  }
  /** The grouping keys as Neo4j sees them. Read-only. */
  async groupingKeys(alerts, asOf, params = C) {
    const rows = await this.run(GROUPING_KEYS, { asOf, hubUsers: params.hubUsers });
    const keysOf = new Map(alerts.map(a => [a.id, new Set()])), label = new Map();
    for (const r of rows) { keysOf.get(r.alert)?.add(r.key); if (!label.has(r.key)) label.set(r.key, { key: r.key, kind: r.kind, text: r.text }); }
    const dropped = new Map();
    for (const h of await this.run(GROUPING_HUBS, { asOf, hubUsers: params.hubUsers })) { label.set(h.key, { key: h.key, kind: h.kind, text: h.text }); dropped.set(h.key, new Set(h.alerts)); }
    return { keysOf, label, dropped };
  }
}

const FIELDS = ['typology', 'key', 'score', 'severity', 'summary', 'total', 'hops', 'count', 'effective', 'listName', 'highRisk', 'risky'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Compare two lists of alerts field by field. Amounts are compared to the cent. */
export function compareAlerts(a, b) {
  const A = new Map(a.map(x => [x.id, x])), B = new Map(b.map(x => [x.id, x])), differing = [];
  const norm = v => typeof v === 'number' ? Math.round(v * 100) / 100 : v;
  for (const [id, x] of A) {
    const y = B.get(id); if (!y) continue;
    const bad = FIELDS.filter(f => !same(norm(x[f] ?? null), norm(y[f] ?? null)));
    for (const f of ['accounts', 'customers', 'transfers']) if (!same([...(x[f] ?? [])].sort(), [...(y[f] ?? [])].sort())) bad.push(f);
    if (!same(x.evidence ?? null, y.evidence ?? null)) bad.push('evidence');
    if (bad.length) differing.push({ id, fields: bad });
  }
  const onlyA = [...A.keys()].filter(i => !B.has(i)).sort(), onlyB = [...B.keys()].filter(i => !A.has(i)).sort();
  return { same: !onlyA.length && !onlyB.length && !differing.length, onlyA, onlyB, differing, count: [a.length, b.length] };
}
