import * as Q from './cypher.mjs';
import { HUB_LIMIT, REVIEW_AT, ruleCheck } from './decision.mjs';

export function auraConfig(env = process.env) {
  const uri = env.NEO4J_URI?.trim(), username = env.NEO4J_USERNAME?.trim(), password = env.NEO4J_PASSWORD;
  if (!uri || !username || !password) return null;
  return { uri, username, password, database: env.NEO4J_DATABASE?.trim() || 'neo4j', caFile: env.NEO4J_CA_FILE?.trim() || null };
}

// Where the graph lives, without any credentials. Shown on the Model page so a reviewer can see what the app is talking to.
export function describeTarget(cfg) {
  if (!cfg) return { kind: 'in-memory', host: null, scheme: null, encrypted: false, customCa: false, note: 'No database connected. Data stays in this process.' };
  const u = new URL(cfg.uri), scheme = u.protocol.replace(':', ''), aura = /\.databases\.neo4j\.io$/.test(u.hostname);
  const encrypted = /\+s(sc)?$/.test(scheme) || !!cfg.caFile;
  return { kind: aura ? 'neo4j-aura' : 'self-hosted', host: u.hostname, scheme, encrypted, customCa: !!cfg.caFile, database: cfg.database,
    note: aura ? 'Neo4j Aura (managed cloud). Suitable for demos; a bank would normally run its own environment.' : encrypted ? 'Self-hosted or private-cloud Neo4j with an encrypted connection.' : 'Self-hosted Neo4j WITHOUT transport encryption. Do not use outside a trusted network.' };
}

export class Neo4jGraph {
  kind = 'neo4j';
  static async connect(cfg) {
    const neo4j = (await import('neo4j-driver')).default;
    // A private certificate authority (common for a bank's own servers) needs a plain bolt:// or neo4j:// address plus the CA file.
    // The "+s" and "+ssc" address forms use the system trust store or skip checking, so they cannot be combined with it.
    if (cfg.caFile && /\+s(sc)?:/.test(cfg.uri)) throw new Error('NEO4J_CA_FILE needs a bolt:// or neo4j:// address, not bolt+s or neo4j+s');
    const tls = cfg.caFile ? { encrypted: true, trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES', trustedCertificates: [cfg.caFile] } : {};
    const driver = neo4j.driver(cfg.uri, neo4j.auth.basic(cfg.username, cfg.password), {
      connectionTimeout: 8000, connectionAcquisitionTimeout: 15000, maxConnectionPoolSize: 20, ...tls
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

  // ---- loading -----------------------------------------------------------------------------------
  async load(ds, onProgress = () => {}) {
    for (const s of Q.SCHEMA) await this.run(s);
    onProgress('Clearing previous TraceLane data');
    const where = Q.LABELS.map(l => 'n:' + l).join(' OR ');
    for (;;) { const [{ c }] = await this.run(`MATCH (n) WHERE ${where} WITH n LIMIT 2000 DETACH DELETE n RETURN count(*) AS c`); if (!c) break; }
    const rows = ds.apps.map(a => this.#row(a, false));
    for (let i = 0; i < rows.length; i += 400) {
      await this.run(Q.LOAD, { rows: rows.slice(i, i + 400) });
      onProgress(`Loaded ${Math.min(i + 400, rows.length)} / ${rows.length} applications`);
    }
    onProgress('Computing identifier sharing');
    await this.run(Q.DEGREES, { ids: null });
    return this;
  }
  #row(a, live) {
    const { decision } = ruleCheck(a);
    return {
      id: a.id, phone: slim(a.phone), device: slim(a.device), bank: slim(a.bank), address: slim(a.address), employer: slim(a.employer), dealer: slim(a.dealer),
      props: { name: a.name, label: a.name + ' · ' + a.id, income: a.income, commitments: a.commitments, price: a.price, down: a.down, amount: a.amount,
        term: a.term, submittedAt: a.submittedAt, fraud: !!a.fraud, fraudConfirmedAt: a.fraudConfirmedAt ?? null, ruleDecision: decision, graphScore: 0, live }
    };
  }
  async addLive(a) {
    await this.run(Q.LOAD, { rows: [this.#row(a, true)] });
    await this.run(Q.DEGREES, { ids: [a.phone.id, a.device.id, a.bank.id, a.address.id, a.employer.id, a.dealer.id] });
  }
  async resetLive() {
    await this.run('MATCH (a:LoanApp {live: true}) DETACH DELETE a');
    await this.run('MATCH (e) WHERE (e:Phone OR e:Device OR e:BankAccount OR e:Address OR e:Employer) AND NOT (e)<--() DELETE e');
    await this.run(Q.DEGREES, { ids: null });
  }
  async ready() { const [{ c }] = await this.run('MATCH (a:LoanApp) RETURN count(a) AS c'); return c > 0; }

  // ---- graph signals -----------------------------------------------------------------------------
  async fraudPaths(id, asOf) {
    const rows = await this.run(Q.FRAUD_PATHS, Q.params(id, asOf));
    const best = new Map();
    for (const r of rows) {
      const prev = best.get(r.fraudId);
      if (!prev || r.hops < prev.hops || (r.hops === prev.hops && r.weak < prev.weak)) best.set(r.fraudId, r);
    }
    return [...best.values()].sort((a, b) => a.hops - b.hops || a.weak - b.weak || a.fraudId.localeCompare(b.fraudId)).map(r => ({
      id: r.fraudId, name: r.name, hops: r.hops, weak: r.weak,
      path: shapePath(r.nodes, r.rels)
    }));
  }
  async cluster(id, asOf) {
    const [row] = await this.run(Q.CLUSTER, Q.params(id, asOf));
    const ids = [id, ...row.ids].sort();
    const [{ entities }] = await this.run(Q.DENSITY, { ids });
    return { ids, size: ids.length, confirmedOthers: row.confirmedOthers, denseEntities: entities };
  }
  async ownShares(id, asOf) { return this.run(Q.OWN_SHARES, Q.params(id, asOf)); }
  async subgraph(id, asOf) {
    const rows = await this.run(Q.SUBGRAPH, Q.params(id, asOf));
    const nodes = new Map(), edges = new Map();
    for (const r of rows) {
      for (const n of r.nodes) nodes.set(n.id, { ...n, fraud: !!n.fraud, score: n.score ?? 0 });
      for (const e of r.edges) edges.set(e.from + '>' + e.to, e);
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()] };
  }
  async candidates() { return (await this.run(Q.CANDIDATES, { hub: HUB_LIMIT })).map(r => r.id); }
  async strongPairs() {
    const rows = await this.run(Q.STRONG_PAIRS);
    return rows.flatMap(r => { const ids = [...r.ids].sort(); return ids.slice(1).map(b => ({ a: ids[0], b, via: r.via })); });
  }
  // read-only: submission-day score of every stored application (used for the threshold sweep)
  async pitScores() { return (await this.run('MATCH (a:LoanApp) WHERE a.live = false RETURN a.id AS id, coalesce(a.pitScore, 0) AS pit')).map(r => ({ id: r.id, pit: Number(r.pit) })); }
  async writeScores(rows) {
    for (let i = 0; i < rows.length; i += 500) await this.run(Q.WRITE_SCORES, { rows: rows.slice(i, i + 500) });
  }

  // ---- reads for the UI --------------------------------------------------------------------------
  async getApp(id) {
    const [row] = await this.run(`MATCH (a:LoanApp {id: $id})
      OPTIONAL MATCH (a)-[r]->(e) WHERE type(r) IN ['USES_PHONE','USES_DEVICE','PAYS_FROM','LIVES_AT','WORKS_AT','VIA_DEALER']
      RETURN a {.*} AS a, collect({rel: type(r), id: e.id, label: e.label, kind: head(labels(e)), degree: e.degree}) AS links`, { id });
    if (!row) return null;
    const by = rel => { const l = row.links.find(x => x.rel === rel); return l && { id: l.id, kind: l.kind, label: l.label, degree: l.degree }; };
    return { id, ...row.a, phone: by('USES_PHONE'), device: by('USES_DEVICE'), bank: by('PAYS_FROM'), address: by('LIVES_AT'), employer: by('WORKS_AT'), dealer: by('VIA_DEALER') };
  }
  async list({ filter = 'flagged', q = '', ring = null, limit = 60, offset = 0 }) {
    const where = [filter === 'live' ? 'a.live = true' : 'a.live = false'];
    const p = { review: REVIEW_AT, ring, q: q.toLowerCase(), limit: this.neo4j.int(limit), offset: this.neo4j.int(offset) };
    if (filter === 'flagged') where.push('a.graphScore >= $review');
    if (filter === 'saved') where.push("a.ruleDecision = 'approve' AND a.graphScore >= $review AND a.fraud = false");
    if (filter === 'fraud') where.push('a.fraud = true');
    if (ring) where.push('a.ringId = $ring');
    if (q) where.push('(toLower(a.id) CONTAINS $q OR toLower(a.name) CONTAINS $q)');
    const w = 'WHERE ' + where.join(' AND ');
    const [{ total }] = await this.run(`MATCH (a:LoanApp) ${w} RETURN count(a) AS total`, p);
    const rows = await this.run(`MATCH (a:LoanApp) ${w}
      RETURN a.id AS id, a.name AS name, a.amount AS amount, a.submittedAt AS submittedAt, a.ruleDecision AS ruleDecision,
             coalesce(a.graphScore, 0) AS graphScore, a.graphDecision AS graphDecision, a.nearestFraudHops AS nearestFraudHops,
             a.ringId AS ringId, a.fraud = true AS fraud, a.live = true AS live
      ORDER BY graphScore DESC, id SKIP $offset LIMIT $limit`, p);
    return { total, rows };
  }
  async overview() {
    const [k] = await this.run(`MATCH (a:LoanApp) WHERE a.live = false RETURN count(a) AS apps,
      sum(CASE WHEN a.fraud THEN 1 ELSE 0 END) AS confirmedFraud,
      sum(CASE WHEN a.ruleDecision = 'approve' THEN 1 ELSE 0 END) AS rulesApproved,
      sum(CASE WHEN a.graphScore >= $review THEN 1 ELSE 0 END) AS graphFlagged,
      sum(CASE WHEN a.ruleDecision = 'approve' AND a.graphScore >= $review AND a.fraud = false THEN 1 ELSE 0 END) AS savedByGraph`, { review: REVIEW_AT });
    const rings = await this.run(`MATCH (a:LoanApp) WHERE a.live = false AND a.ringId IS NOT NULL
      RETURN a.ringId AS id, count(a) AS members, sum(CASE WHEN a.fraud THEN 1 ELSE 0 END) AS confirmed, sum(a.amount) AS exposure,
             sum(CASE WHEN a.ruleDecision = 'approve' THEN 1 ELSE 0 END) AS approvedByRules, min(a.submittedAt) AS first, max(a.submittedAt) AS last
      ORDER BY members DESC, id`);
    return { ...k, rings };
  }
  async counts() {
    const [a] = await this.run('MATCH (a:LoanApp) WHERE a.live = false RETURN count(a) AS n');
    const [e] = await this.run('MATCH (e) WHERE e:Phone OR e:Device OR e:BankAccount OR e:Address OR e:Employer OR e:Dealership RETURN count(e) AS n');
    const [r] = await this.run("MATCH (:LoanApp)-[r]->() WHERE type(r) IN ['USES_PHONE','USES_DEVICE','PAYS_FROM','LIVES_AT','WORKS_AT','VIA_DEALER'] RETURN count(r) AS n");
    return { applications: a.n, entities: e.n, relationships: r.n };
  }
}

const slim = e => ({ id: e.id, label: e.label });

// Neo4j returns two relationships per application hop (app -> identifier, identifier -> app); the UI wants one per hop.
export function shapePath(nodes, rels) {
  const hops = Math.floor(rels.length / 2);
  return {
    nodes: nodes.map(n => ({ ...n, fraud: !!n.fraud })),
    rels: Array.from({ length: hops }, (_, i) => ({ type: rels[2 * i], from: nodes[2 * i].id, via: nodes[2 * i + 1].id, to: nodes[2 * i + 2].id }))
  };
}
