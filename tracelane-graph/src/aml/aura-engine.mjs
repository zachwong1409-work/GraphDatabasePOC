// The AML pages' data source when TRACELANE_AML_ENGINE=aura: the same interface the in-memory engine offers (detections, alert lists,
// alert detail, grouping keys), answered by read-only Cypher against the AML data in Neo4j Aura. Nothing here writes to Aura.
// Alert status and decisions are not stored here either: they live in TraceLane's hash-chained case log, as in memory mode.
// A query that does not finish in time is an error, never a quietly missing typology.
import { AML_DETECTIONS, AML_HIGH_RISK, toAml } from './aura.mjs';
import { involved, C } from './consolidate.mjs';
import { P, networkView, sortUniq } from './detect.mjs';
import * as Q from './cypher.mjs';

const err = (code, msg) => Object.assign(new Error(msg), { code });
export const Aq = {
  edges: toAml(Q.ALERT_EDGES), nodes: toAml(Q.ALERT_NODES), customers: toAml(Q.ALERT_CUSTOMERS),
  ownersByAccount: 'MATCH (c:AmlCustomer)-[:AML_OWNS]->(a:AmlAccount) WHERE a.id IN $ids RETURN a.id AS id, c.name AS name',
  names: 'MATCH (c:AmlCustomer) WHERE c.id IN $ids RETURN c.id AS id, c.name AS name',
  // customers by account: who owns each subject account (the grouping needs the owner)
  ownerIds: 'MATCH (c:AmlCustomer)-[:AML_OWNS]->(a:AmlAccount) WHERE a.id IN $ids RETURN a.id AS id, c.id AS owner',
  // strong-link keys for alerts passed in as parameters, so nothing has to be written to Aura first
  keys: `
UNWIND $alerts AS al UNWIND al.customers AS cid
MATCH (c:AmlCustomer {id: cid})
RETURN al.id AS alert, 'C:' + c.id AS key, 'customer' AS kind, c.name AS text
UNION
UNWIND $alerts AS al UNWIND al.subjects AS aid
MATCH (a:AmlAccount {id: aid})
RETURN al.id AS alert, 'A:' + a.id AS key, 'account' AS kind, a.id AS text
UNION
UNWIND $alerts AS al UNWIND al.customers AS cid
MATCH (:AmlCustomer {id: cid})-[h:AML_HAS_IDENTIFIER]->(i:AmlIdentifier) WHERE i.kind IN ['phone', 'device'] AND h.since <= $asOf
MATCH (i)<-[h2:AML_HAS_IDENTIFIER]-(u:AmlCustomer) WHERE h2.since <= $asOf
WITH al.id AS alert, i, count(DISTINCT u) AS users WHERE users <= $hubUsers
RETURN alert, 'I:' + i.id AS key, i.kind AS kind, i.kind + ' •••• ' + right(toString(i.value), 4) AS text`.trim(),
  hubs: `
UNWIND $alerts AS al UNWIND al.customers AS cid
MATCH (:AmlCustomer {id: cid})-[h:AML_HAS_IDENTIFIER]->(i:AmlIdentifier) WHERE i.kind IN ['phone', 'device'] AND h.since <= $asOf
MATCH (i)<-[h2:AML_HAS_IDENTIFIER]-(u:AmlCustomer) WHERE h2.since <= $asOf
WITH al.id AS alert, i, count(DISTINCT u) AS users WHERE users > $hubUsers
RETURN 'I:' + i.id AS key, i.kind AS kind, i.kind + ' •••• ' + right(toString(i.value), 4) AS text, collect(DISTINCT alert) AS alerts`.trim()
};

export class AuraEngine {
  kind = 'neo4j';
  alerts = new Map();
  constructor(client, { timeoutMs = 60000 } = {}) { this.client = client; this.timeoutMs = timeoutMs; this.owners = new Map(); this.names = new Map(); }

  async #read(label, q, p = {}) {
    const r = await this.client.read(q, p, this.timeoutMs);
    if (r.timedOut) throw err(503, `Neo4j did not finish the ${label} query within ${this.timeoutMs / 1000} s`);
    return r.rows;
  }
  async ready() { return true; }
  async close() {}

  // ---- the engine contract runDetection uses -------------------------------------------------------
  async detections(asOf) {
    const out = {};
    for (const [typology, q] of Object.entries(AML_DETECTIONS)) out[typology] = await this.#read(typology, q, { ...P, asOf });
    return out;
  }
  async highRisk(ids) { return ids.length ? (await this.#read('high-risk', AML_HIGH_RISK, { ids })).map(r => r.id) : []; }
  // kept in this process only: Aura is not written to
  async upsertAlerts(alerts, { asOf, now }) {
    for (const a of alerts) this.alerts.set(a.id, { ...a, status: 'open', firstDetectedAt: now, lastDetectedAt: now, asOf });
    const subjects = sortUniq(alerts.flatMap(a => a.subjects ?? [])), accounts = sortUniq(alerts.flatMap(a => a.accounts)), customers = sortUniq(alerts.flatMap(a => a.customers));
    this.owners = new Map(subjects.length ? (await this.#read('owners', Aq.ownerIds, { ids: subjects })).map(r => [r.id, r.owner]) : []);
    const byAccount = new Map(accounts.length ? (await this.#read('account owners', Aq.ownersByAccount, { ids: accounts })).map(r => [r.id, r.name]) : []);
    const byCustomer = new Map(customers.length ? (await this.#read('names', Aq.names, { ids: customers })).map(r => [r.id, r.name]) : []);
    this.names = { byAccount, byCustomer };
  }
  rawAlerts() { return [...this.alerts.values()]; }

  // ---- what the pages ask for ----------------------------------------------------------------------
  #owners(a) {
    const names = [...a.accounts.map(id => this.names.byAccount.get(id)), ...a.customers.map(id => this.names.byCustomer.get(id))];
    return [...new Set(names.filter(Boolean))].slice(0, 4);
  }
  async listAlerts(status = null) {
    return [...this.alerts.values()].filter(a => !status || a.status === status)
      .map(({ accounts, customers, evidence, ...a }) => ({ ...a, owners: this.#owners({ accounts, customers }) }))
      .sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  }
  async alert(id) {
    const { accounts, customers, evidence, ...alert } = this.alerts.get(id) ?? {};
    if (!alert.id) return null;
    if (evidence) {
      const extraIds = new Set(evidence.extra.map(e => e.id)), ids = [...new Set(evidence.edges.flatMap(e => [e.source, e.target]))].filter(i => !extraIds.has(i));
      const rows = ids.length ? await this.#read('parties', Aq.customers, { ids }) : [];
      return { alert, decisions: [], network: networkView(evidence, ids.map(i => rows.find(r => r.id === i)).filter(Boolean)) };
    }
    const edges = alert.transfers.length ? await this.#read('transfers', Aq.edges, { ids: alert.transfers }) : [];
    const accIds = [...new Set(edges.flatMap(e => [e.source, e.target]))], nodes = accIds.length ? await this.#read('accounts', Aq.nodes, { ids: accIds }) : [];
    const order = new Map(accIds.map((x, i) => [x, i]));
    return { alert, decisions: [], nodes: nodes.map(n => ({ id: n.id, kind: n.kind, openedAt: n.openedAt, owner: n.owner ?? null, risk: n.risk ?? null, pep: n.pep ?? null, country: n.country ?? null })).sort((a, b) => order.get(a.id) - order.get(b.id)),
      edges: edges.map(e => ({ id: e.id, source: e.source, target: e.target, amount: e.amount, at: e.at })).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)) };
  }

  /** Strong-link keys for case grouping, found by walking the graph in Neo4j (read-only). Same output shape as consolidate.buildKeys. */
  async buildKeys(alerts, asOf, params = C) {
    const ctx = { ownerOf: id => this.owners.get(id) ?? null }, rows = alerts.map(a => { const v = involved(a, ctx, params); return { id: a.id, customers: v.customers, subjects: v.subjects }; });
    const keysOf = new Map(alerts.map(a => [a.id, new Set()])), label = new Map(), dropped = new Map();
    for (const r of await this.#read('grouping keys', Aq.keys, { alerts: rows, asOf, hubUsers: params.hubUsers })) { keysOf.get(r.alert)?.add(r.key); if (!label.has(r.key)) label.set(r.key, { key: r.key, kind: r.kind, text: r.text }); }
    for (const h of await this.#read('grouping hubs', Aq.hubs, { alerts: rows, asOf, hubUsers: params.hubUsers })) { label.set(h.key, { key: h.key, kind: h.kind, text: h.text }); dropped.set(h.key, new Set(h.alerts)); }
    return { keysOf, label, dropped };
  }
}
