// In-memory twin of the Neo4j engine. Same questions, same answers, no database. It exists so the
// product can be tested offline and so `npm run verify` can check Aura against an independent oracle.
import { HUB_LIMIT, MAX_FRAUD_HOPS, CLUSTER_HOPS, LINK_REL, WEAK_REL, REVIEW_AT, ruleCheck } from './decision.mjs';

const RELS = { phone: 'USES_PHONE', device: 'USES_DEVICE', bank: 'PAYS_FROM', address: 'LIVES_AT', employer: 'WORKS_AT' };
const STRONG_KINDS = new Set(['Phone', 'Device', 'BankAccount']);

export class MemoryGraph {
  kind = 'memory';
  constructor() { this.apps = new Map(); this.ents = new Map(); this.links = new Map(); }

  async load(ds) { for (const a of ds.apps) this.#add(a, false); return this; }
  async addLive(a) { this.#add(a, true); }
  async resetLive() { for (const a of [...this.apps.values()].filter(x => x.live)) this.#remove(a.id); }
  async ready() { return this.apps.size > 0; }
  async close() {}

  #add(a, live) {
    const rules = ruleCheck(a);
    this.apps.set(a.id, { ...a, live, ruleDecision: rules.decision, graphScore: 0 });
    const mine = [];
    for (const [field, rel] of Object.entries(RELS)) {
      const e = a[field];
      if (!this.ents.has(e.id)) this.ents.set(e.id, { id: e.id, kind: e.kind, label: e.label, apps: new Set() });
      this.ents.get(e.id).apps.add(a.id);
      mine.push({ rel, entity: e.id });
    }
    this.links.set(a.id, mine);
  }
  #remove(id) {
    for (const l of this.links.get(id) ?? []) { const e = this.ents.get(l.entity); e.apps.delete(id); if (!e.apps.size) this.ents.delete(l.entity); }
    this.links.delete(id); this.apps.delete(id);
  }
  #allowed(entityId) {
    const e = this.ents.get(entityId);
    return STRONG_KINDS.has(e.kind) || e.apps.size <= HUB_LIMIT;
  }
  #visible(appId, asOf) { return this.apps.get(appId).submittedAt <= asOf; }
  #appNode(id, asOf) { const a = this.apps.get(id); return { id, kind: 'LoanApp', label: a.name + ' · ' + id, fraud: !!(a.fraud && a.fraudConfirmedAt <= asOf) }; }
  #entNode(id) { const e = this.ents.get(id); return { id, kind: e.kind, label: e.label, fraud: false }; }
  *#neighbours(id, asOf, strongOnly = false) {
    for (const l of this.links.get(id)) {
      if (strongOnly && WEAK_REL.includes(l.rel)) continue;
      if (!this.#allowed(l.entity)) continue;
      for (const o of this.ents.get(l.entity).apps) if (o !== id && this.#visible(o, asOf)) yield { rel: l.rel, entity: l.entity, app: o };
    }
  }

  // Best (shortest, then least-weak) simple path to each confirmed-fraud application within MAX_FRAUD_HOPS.
  async fraudPaths(id, asOf) {
    const best = new Map();
    const walk = (cur, hops, weak, trail, rels) => {
      if (hops > 0) {
        const a = this.apps.get(cur);
        if (a.fraud && a.fraudConfirmedAt <= asOf) {
          const prev = best.get(cur);
          if (!prev || hops < prev.hops || (hops === prev.hops && weak < prev.weak)) best.set(cur, { id: cur, name: a.name, hops, weak, trail: [...trail], rels: [...rels] });
        }
      }
      if (hops === MAX_FRAUD_HOPS) return;
      for (const n of this.#neighbours(cur, asOf)) {
        if (trail.includes(n.app)) continue;
        trail.push(n.entity, n.app); rels.push(n.rel);
        walk(n.app, hops + 1, weak + (WEAK_REL.includes(n.rel) ? 1 : 0), trail, rels);
        trail.pop(); trail.pop(); rels.pop();
      }
    };
    if (this.apps.has(id) && this.#visible(id, asOf)) walk(id, 0, 0, [id], []);
    return [...best.values()].sort((a, b) => a.hops - b.hops || a.weak - b.weak || a.id.localeCompare(b.id)).map(p => ({
      id: p.id, name: p.name, hops: p.hops, weak: p.weak,
      path: { nodes: p.trail.map(x => this.apps.has(x) ? this.#appNode(x, asOf) : this.#entNode(x)),
        rels: p.rels.map((type, i) => ({ type, from: p.trail[2 * i], via: p.trail[2 * i + 1], to: p.trail[2 * i + 2] })) }
    }));
  }

  async cluster(id, asOf) {
    const seen = new Set([id]); let frontier = [id];
    for (let d = 0; d < CLUSTER_HOPS; d++) {
      const next = [];
      for (const cur of frontier) for (const n of this.#neighbours(cur, asOf, true)) if (!seen.has(n.app)) { seen.add(n.app); next.push(n.app); }
      frontier = next;
    }
    const ids = [...seen].sort();
    const confirmedOthers = ids.filter(x => x !== id).filter(x => { const a = this.apps.get(x); return a.fraud && a.fraudConfirmedAt <= asOf; }).length;
    // strong identifiers used by two or more applications inside the neighbourhood
    const use = new Map();
    for (const x of ids) for (const l of this.links.get(x)) if (['USES_PHONE', 'USES_DEVICE', 'PAYS_FROM'].includes(l.rel)) use.set(l.entity, (use.get(l.entity) ?? 0) + 1);
    const entities = [...use.values()].filter(n => n >= 2).length;
    return { ids, size: ids.length, confirmedOthers, denseEntities: entities };
  }

  async ownShares(id, asOf) {
    const out = [];
    for (const l of this.links.get(id)) {
      if (!this.#allowed(l.entity)) continue;
      const others = [...this.ents.get(l.entity).apps].filter(o => o !== id && this.#visible(o, asOf)).sort();
      if (others.length) out.push({ rel: l.rel, entity: l.entity, label: this.ents.get(l.entity).label, others: others.length, sample: others.slice(0, 6) });
    }
    return out.sort((a, b) => a.entity.localeCompare(b.entity));
  }

  async subgraph(id, asOf, hops = 3) {
    const nodes = new Map(), edges = new Map();
    const seen = new Set([id]); let frontier = [id];
    nodes.set(id, this.#appNode(id, asOf));
    for (let d = 0; d < hops; d++) {
      const next = [];
      for (const cur of frontier) {
        for (const l of this.links.get(cur)) if (this.#allowed(l.entity)) { nodes.set(l.entity, this.#entNode(l.entity)); edges.set(cur + '>' + l.entity, { type: l.rel, from: cur, to: l.entity }); }
      }
      for (const cur of frontier) for (const n of this.#neighbours(cur, asOf)) {
        nodes.set(n.entity, this.#entNode(n.entity)); nodes.set(n.app, this.#appNode(n.app, asOf));
        edges.set(cur + '>' + n.entity, { type: n.rel, from: cur, to: n.entity });
        edges.set(n.app + '>' + n.entity, { type: n.rel, from: n.app, to: n.entity });
        if (!seen.has(n.app)) { seen.add(n.app); next.push(n.app); }
      }
      frontier = next;
    }
    for (const n of nodes.values()) if (n.kind === 'LoanApp') { const a = this.apps.get(n.id); n.score = a.graphScore ?? 0; n.ring = a.ring ?? null; }
    return { nodes: [...nodes.values()], edges: [...edges.values()] };
  }

  async candidates() {
    return [...this.apps.values()].filter(a => !a.live && this.links.get(a.id).some(l => this.#allowed(l.entity) && this.ents.get(l.entity).apps.size > 1)).map(a => a.id).sort();
  }

  async pitScores() { return [...this.apps.values()].filter(a => !a.live).map(a => ({ id: a.id, pit: a.pitScore ?? 0 })); }

  // strong-identifier links between applications, used to find rings
  async strongPairs() {
    const pairs = [];
    for (const e of this.ents.values()) {
      if (!STRONG_KINDS.has(e.kind)) continue;
      const ids = [...e.apps].filter(x => !this.apps.get(x).live).sort();
      for (let i = 1; i < ids.length; i++) pairs.push({ a: ids[0], b: ids[i], via: e.id });
    }
    return pairs;
  }

  async writeScores(rows) {
    for (const r of rows) { const a = this.apps.get(r.id); if (a) Object.assign(a, { graphScore: r.score, pitScore: r.pit, nearestFraudHops: r.hops, graphDecision: r.decision, ringId: r.ring ?? null }); }
  }

  async getApp(id) { const a = this.apps.get(id); return a ? this.#publicApp(a) : null; }
  #publicApp(a) {
    const { who, when, ...rest } = a;
    return { ...rest, phone: a.phone, device: a.device };
  }

  async list({ filter = 'flagged', q = '', ring = null, limit = 60, offset = 0 }) {
    let rows = [...this.apps.values()].filter(a => !a.live);
    if (filter === 'flagged') rows = rows.filter(a => a.graphScore >= REVIEW_AT);
    if (filter === 'saved') rows = rows.filter(a => a.ruleDecision === 'approve' && a.graphScore >= REVIEW_AT && !a.fraud);
    if (filter === 'fraud') rows = rows.filter(a => a.fraud);
    if (filter === 'live') rows = [...this.apps.values()].filter(a => a.live);
    if (ring) rows = rows.filter(a => a.ringId === ring);
    if (q) { const s = q.toLowerCase(); rows = rows.filter(a => a.id.toLowerCase().includes(s) || a.name.toLowerCase().includes(s)); }
    rows.sort((a, b) => b.graphScore - a.graphScore || a.id.localeCompare(b.id));
    return { total: rows.length, rows: rows.slice(offset, offset + limit).map(a => this.#row(a)) };
  }
  #row(a) {
    return { id: a.id, name: a.name, amount: a.amount, submittedAt: a.submittedAt, ruleDecision: a.ruleDecision, graphScore: a.graphScore ?? 0,
      graphDecision: a.graphDecision ?? null, nearestFraudHops: a.nearestFraudHops ?? null, ringId: a.ringId ?? null, fraud: !!a.fraud, live: !!a.live };
  }

  async overview() {
    const apps = [...this.apps.values()].filter(a => !a.live);
    const rings = new Map();
    for (const a of apps) if (a.ringId) {
      const r = rings.get(a.ringId) ?? { id: a.ringId, members: 0, confirmed: 0, exposure: 0, approvedByRules: 0, first: a.submittedAt, last: a.submittedAt };
      r.members++; r.confirmed += a.fraud ? 1 : 0; r.exposure += a.amount; r.approvedByRules += a.ruleDecision === 'approve' ? 1 : 0;
      if (a.submittedAt < r.first) r.first = a.submittedAt; if (a.submittedAt > r.last) r.last = a.submittedAt;
      rings.set(a.ringId, r);
    }
    return {
      apps: apps.length, confirmedFraud: apps.filter(a => a.fraud).length,
      rulesApproved: apps.filter(a => a.ruleDecision === 'approve').length,
      graphFlagged: apps.filter(a => a.graphScore >= REVIEW_AT).length,
      savedByGraph: apps.filter(a => a.ruleDecision === 'approve' && a.graphScore >= REVIEW_AT && !a.fraud).length,
      rings: [...rings.values()].sort((a, b) => b.members - a.members || a.id.localeCompare(b.id))
    };
  }
  async counts() {
    return { applications: [...this.apps.values()].filter(a => !a.live).length, entities: this.ents.size,
      relationships: [...this.links.values()].reduce((s, l) => s + l.length, 0) };
  }
}
