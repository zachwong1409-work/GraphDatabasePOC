import * as Q from './cypher.mjs';
import { P, OUTCOMES, networkView } from './detect.mjs';

export function auraConfig(env = process.env) {
  const uri = env.NEO4J_URI?.trim(), username = env.NEO4J_USERNAME?.trim(), password = env.NEO4J_PASSWORD;
  if (!uri || !username || !password) return null;
  return { uri, username, password, database: env.NEO4J_DATABASE?.trim() || 'neo4j' };
}

const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export class Neo4jGraph {
  kind = 'neo4j';
  static async connect(cfg) {
    const neo4j = (await import('neo4j-driver')).default;
    const driver = neo4j.driver(cfg.uri, neo4j.auth.basic(cfg.username, cfg.password), {
      connectionTimeout: 8000, connectionAcquisitionTimeout: 15000, maxConnectionPoolSize: 20
    });
    await driver.verifyConnectivity({ database: cfg.database });
    return new Neo4jGraph(driver, neo4j, cfg.database);
  }
  constructor(driver, neo4j, database) { this.driver = driver; this.neo4j = neo4j; this.database = database; }
  close() { return this.driver.close(); }

  plain(v) {
    if (this.neo4j.isInt(v)) return v.toNumber();
    if (Array.isArray(v)) return v.map(x => this.plain(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.plain(x)]));
    return v;
  }
  async run(query, parameters = {}) {
    const r = await this.driver.executeQuery(query, parameters, { database: this.database });
    return r.records.map(rec => this.plain(rec.toObject()));
  }
  async drain(query) { for (;;) { const [{ c }] = await this.run(query); if (!c) break; } }

  // ---- loading ---------------------------------------------------------------------------------
  async load(ds, onProgress = () => {}) {
    for (const s of Q.SCHEMA) await this.run(s);
    onProgress('Clearing previous AML data');
    await this.drain(Q.CLEAR);
    onProgress(`Loading ${ds.customers.length} customers`);
    for (const rows of chunks(ds.customers, 500)) await this.run(Q.LOAD_CUSTOMERS, { rows });
    onProgress(`Loading ${ds.accounts.length} accounts`);
    for (const rows of chunks(ds.accounts, 500)) await this.run(Q.LOAD_ACCOUNTS, { rows });
    onProgress(`Loading ${ds.identifiers.length} identifiers, ${ds.holdings.length} ownership links and ${ds.listed.length} watchlist entries`);
    for (const rows of chunks(ds.listed, 500)) await this.run(Q.LOAD_LISTED, { rows });
    for (const rows of chunks(ds.identifiers, 500)) await this.run(Q.LOAD_IDENTIFIERS, { rows });
    for (const rows of chunks(ds.holdings, 500)) await this.run(Q.LOAD_HOLDINGS, { rows });
    for (let i = 0; i < ds.transfers.length; i += 1000) {
      await this.run(Q.LOAD_TRANSFERS, { rows: ds.transfers.slice(i, i + 1000) });
      onProgress(`Loaded ${Math.min(i + 1000, ds.transfers.length)} / ${ds.transfers.length} transfers`);
    }
    return this;
  }
  async ready() { const [{ c }] = await this.run('MATCH (a:Account) RETURN count(a) AS c'); return c > 0; }
  async counts() { return (await this.run(Q.COUNTS))[0]; }

  // ---- detection -------------------------------------------------------------------------------
  async detections(asOf) {
    const out = {};
    for (const [typology, query] of Object.entries(Q.DETECTIONS)) out[typology] = await this.run(query, { ...P, asOf });
    return out;
  }
  async highRisk(ids) { return ids.length ? (await this.run(Q.HIGH_RISK, { ids })).map(r => r.id) : []; }
  async upsertAlerts(alerts, { asOf, now }) {
    const rows = alerts.map(a => ({ id: a.id, typology: a.typology, key: a.key, score: a.score, severity: a.severity, total: a.total,
      count: a.count, hops: a.hops, effective: a.effective, highRisk: a.highRisk, summary: a.summary, transfers: a.transfers,
      evidence: a.evidence ? JSON.stringify(a.evidence) : null, accounts: a.accounts, customers: a.customers }));
    for (const chunk of chunks(rows, 100)) {
      await this.run(Q.UPSERT_ALERTS, { alerts: chunk, now, asOf });
      await this.run(Q.LINK_ACCOUNTS, { alerts: chunk });
      await this.run(Q.LINK_CUSTOMERS, { alerts: chunk });
    }
  }

  // ---- alerts and cases ------------------------------------------------------------------------
  async listAlerts(status = null) {
    return (await this.run(Q.LIST_ALERTS, { status })).map(({ alert: { evidence, ...alert }, owners }) => ({ ...alert, owners: [...new Set(owners)].slice(0, 4) }));
  }
  async alert(id) {
    const [row] = await this.run(Q.ALERT, { id });
    if (!row) return null;
    const { evidence, ...alert } = row.alert, decisions = row.decisions.sort((a, b) => a.at.localeCompare(b.at));
    if (evidence) {
      const ev = JSON.parse(evidence), ids = [...new Set(ev.edges.flatMap(e => [e.source, e.target]))].filter(i => !ev.extra.some(x => x.id === i));
      return { alert, decisions, network: networkView(ev, ids.length ? await this.run(Q.ALERT_CUSTOMERS, { ids }) : []) };
    }
    const edges = await this.run(Q.ALERT_EDGES, { ids: alert.transfers });
    const ids = [...new Set(edges.flatMap(e => [e.source, e.target]))];
    const nodes = ids.length ? await this.run(Q.ALERT_NODES, { ids }) : [];
    return { alert, decisions, nodes, edges };
  }
  async decide(id, { outcome, reason, by }) {
    const status = OUTCOMES[outcome];
    const rows = await this.run(Q.DECIDE, { id, did: `DC-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`, outcome, reason, by, status, now: new Date().toISOString() });
    return rows.length > 0;
  }
  async resetAlerts() { await this.drain(Q.RESET_ALERTS); }
}
