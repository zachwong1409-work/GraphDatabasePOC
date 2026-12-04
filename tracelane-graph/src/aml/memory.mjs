// Typology engine, ported from the earlier aml-graph build. It was the in-memory twin of the Neo4j engine there.
// Alert status and decisions are NOT kept here: they live in TraceLane's hash-chained case log (see cases.mjs).
// In-memory twin of the Neo4j engine. It implements the same detections in plain JavaScript so that
// (a) the app runs offline, and (b) it serves as an oracle: scripts/verify.mjs compares Aura to it.
import { P, networkView } from './detect.mjs';

export class MemoryGraph {
  kind = 'memory';
  customers = new Map(); accounts = new Map(); transfers = []; alerts = new Map(); decisions = [];
  out = new Map(); inn = new Map(); tById = new Map();

  async load(ds) {
    this.customers = new Map(ds.customers.map(c => [c.id, c]));
    this.accounts = new Map(ds.accounts.map(a => [a.id, a]));
    this.transfers = ds.transfers; this.alerts = new Map(); this.decisions = [];
    this.holdings = ds.holdings; this.listed = ds.listed;
    this.identById = new Map(ds.identifiers.map(i => [i.id, { id: i.id, kind: i.kind, value: i.value }]));
    this.identsOf = new Map(); this.usersOf = new Map(); this.holdsOut = new Map();
    for (const i of ds.identifiers) {
      (this.identsOf.get(i.customerId) ?? this.identsOf.set(i.customerId, []).get(i.customerId)).push(i);
      (this.usersOf.get(i.id) ?? this.usersOf.set(i.id, []).get(i.id)).push(i);
    }
    for (const h of ds.holdings) (this.holdsOut.get(h.from) ?? this.holdsOut.set(h.from, []).get(h.from)).push(h);
    this.out = new Map(); this.inn = new Map(); this.tById = new Map(this.transfers.map(t => [t.id, t]));
    for (const t of this.transfers) {
      (this.out.get(t.from) ?? this.out.set(t.from, []).get(t.from)).push(t);
      (this.inn.get(t.to) ?? this.inn.set(t.to, []).get(t.to)).push(t);
    }
    return this;
  }
  async ready() { return this.accounts.size > 0; }
  async close() {}
  async counts() { return { customers: this.customers.size, accounts: this.accounts.size, transfers: this.transfers.length, alerts: this.alerts.size }; }
  #retail() { return [...this.accounts.values()].filter(a => a.kind === 'retail'); }
  #kind = id => this.accounts.get(id)?.kind;

  async detections(asOf) {
    return { structuring: this.#structuring(asOf), cycle: this.#cycle(asOf), layering: this.#layering(asOf), mule: this.#mule(asOf),
      sanctions: this.#sanctions(asOf), hidden_ownership: this.#hidden(asOf), id_ring: this.#ring(asOf) };
  }

  // listed entries in force at the cutoff, with the person customers whose name key matches
  #matches(asOf, kinds) {
    const out = [];
    for (const l of this.listed) {
      if (!kinds.includes(l.list) || l.listedAt > asOf) continue;
      for (const c of this.customers.values()) if (c.type === 'person' && c.nameKey === l.nameKey) out.push({ l, c });
    }
    return out;
  }
  #sanctions(asOf) {
    const res = [], sanctioned = new Set(this.listed.filter(l => l.list === 'SANCTIONS' && l.listedAt <= asOf).map(l => l.nameKey));
    for (const { l, c: s } of this.#matches(asOf, ['SANCTIONS'])) {
      res.push({ key: s.id, hops: 0, customers: [s.id], listId: l.id, listName: l.name, idents: [] });
      const by = new Map();
      for (const a of this.identsOf.get(s.id) ?? []) {
        const i = this.identById.get(a.id);
        if (!['phone', 'device'].includes(i.kind) || a.since > asOf) continue;
        for (const b of this.usersOf.get(a.id)) {
          const c = this.customers.get(b.customerId);
          if (b.since > asOf || c.id === s.id || sanctioned.has(c.nameKey)) continue;
          (by.get(c.id) ?? by.set(c.id, []).get(c.id)).push(i);
        }
      }
      for (const [cid, idents] of by) res.push({ key: `${cid}<>${s.id}`, hops: 2, customers: [cid, s.id], listId: l.id, listName: l.name, idents });
    }
    return res;
  }
  #hidden(asOf) {
    const res = [];
    for (const { l, c: p } of this.#matches(asOf, ['SANCTIONS', 'PEP'])) {
      const byCo = new Map();
      const dfs = (node, ids, pcts, eff, seen) => {
        for (const h of this.holdsOut.get(node) ?? []) {
          if (h.since > asOf || seen.has(h.to)) continue;
          const nIds = [...ids, h.to], nPcts = [...pcts, h.pct], nEff = eff * h.pct;
          if (this.customers.get(h.to).type === 'company') {
            const e = byCo.get(h.to) ?? byCo.set(h.to, { effective: 0, layers: 0, chains: [] }).get(h.to);
            e.effective += nEff; e.layers = Math.max(e.layers, nPcts.length); e.chains.push({ ids: nIds, pcts: nPcts });
          }
          if (nPcts.length < 4) dfs(h.to, nIds, nPcts, nEff, new Set([...seen, h.to]));
        }
      };
      dfs(p.id, [p.id], [], 1, new Set([p.id]));
      for (const [co, e] of byCo) if (e.layers >= 2 && e.effective > P.uboMin) {
        res.push({ key: `${co}:${p.id}`, customers: [co, p.id], listId: l.id, listName: l.name, listKind: l.list, ...e });
      }
    }
    return res;
  }
  #ring(asOf) {
    const res = [];
    for (const [id, users] of this.usersOf) {
      const i = this.identById.get(id);
      if (!['phone', 'device'].includes(i.kind)) continue;
      const cs = users.filter(u => u.since <= asOf).map(u => this.customers.get(u.customerId));
      if (cs.length >= P.ringMin) res.push({ key: id, kind: i.kind, value: i.value, customers: cs.map(c => c.id), risky: cs.some(c => c.risk === 'high' || c.pep === true) });
    }
    return res;
  }

  #structuring(asOf) {
    const by = new Map();
    for (const t of this.out.get('CASH') ?? []) {
      if (t.at <= asOf && t.amount >= P.band * P.limit && t.amount < P.limit) (by.get(t.to) ?? by.set(t.to, []).get(t.to)).push(t);
    }
    const res = [];
    for (const [a, ts] of by) {
      let best = null;
      for (const t0 of ts) {
        const w = ts.filter(t => t.at >= t0.at && t.at <= t0.at + P.windowMs);
        if (w.length < P.n) continue;
        if (!best || w.length > best.w.length || (w.length === best.w.length && (t0.at < best.t0.at || (t0.at === best.t0.at && t0.id < best.t0.id)))) best = { w, t0 };
      }
      if (!best) continue;
      const total = best.w.reduce((s, t) => s + t.amount, 0);
      if (total >= P.total) res.push({ key: a, accounts: [a, 'CASH'], transfers: best.w.map(t => t.id), total, count: best.w.length });
    }
    return res;
  }

  #cycle(asOf) {
    const res = [];
    for (const a of this.#retail()) {
      const dfs = (node, rs, seen) => {
        for (const t of this.out.get(node) ?? []) {
          if (t.at > asOf || t.amount < P.circleMin) continue;
          const first = rs[0] ?? t;
          if (rs.length && t.at < rs[rs.length - 1].at) continue;
          if (Math.abs(t.amount - first.amount) > P.tol * first.amount) continue;
          if (t.at - first.at > P.circleMs) continue;
          const next = [...rs, t];
          if (t.to === a.id) {
            if (next.length >= 3 && next.length <= 4) res.push({ accounts: [...seen], transfers: next.map(x => x.id), total: next.reduce((s, x) => s + x.amount, 0) });
          } else if (next.length < 4 && !seen.has(t.to)) dfs(t.to, next, new Set([...seen, t.to]));
        }
      };
      dfs(a.id, [], new Set([a.id]));
    }
    return res;
  }

  #layering(asOf) {
    const res = [];
    for (const a of this.#retail()) {
      let best = null;
      // a chain only counts from its true origin: nothing may already have fed its first hop
      const fed = r0 => (this.inn.get(a.id) ?? []).some(t0 => t0.at <= r0.at && t0.at <= asOf && r0.at - t0.at <= P.passMs && r0.amount <= t0.amount && r0.amount >= P.keep * t0.amount);
      const dfs = (node, rs, seen) => {
        for (const t of this.out.get(node) ?? []) {
          if (t.at > asOf || t.amount < P.passMin || seen.has(t.to)) continue;
          const prev = rs[rs.length - 1];
          if (!prev && fed(t)) continue;
          if (prev && !(t.at >= prev.at && t.at - prev.at <= P.passMs && t.amount <= prev.amount && t.amount >= P.keep * prev.amount)) continue;
          const next = [...rs, t], nodes = [...seen, t.to];
          if (next.length >= 3) {
            const sig = next.map(x => x.id).join(',') + ',';
            if (!best || next.length > best.rs.length || (next.length === best.rs.length && sig < best.sig)) best = { rs: next, nodes, sig };
          }
          if (next.length < 5) dfs(t.to, next, new Set(nodes));
        }
      };
      dfs(a.id, [], new Set([a.id]));
      if (best) res.push({ key: a.id, accounts: best.nodes, transfers: best.rs.map(x => x.id), total: best.rs[0].amount });
    }
    return res;
  }

  #mule(asOf) {
    const res = [];
    for (const m of this.#retail()) {
      const ins = (this.inn.get(m.id) ?? []).filter(t => t.at <= asOf && this.#kind(t.from) === 'retail');
      if (!ins.length) continue;
      const first = Math.min(...ins.map(t => t.at));
      if (!(m.openedAt >= first - P.ageMs)) continue;
      const win = ins.filter(t => t.at >= first && t.at <= first + P.weekMs);
      const senders = [...new Set(win.map(t => t.from))];
      if (senders.length < P.muleSenders) continue;
      const outs = (this.out.get(m.id) ?? []).filter(t => t.at >= first && t.at <= first + P.weekMs + P.outMs && t.at <= asOf);
      if (!outs.length) continue;
      const inTotal = win.reduce((s, t) => s + t.amount, 0), outTotal = outs.reduce((s, t) => s + t.amount, 0);
      if (outTotal < P.share * inTotal) continue;
      res.push({ key: m.id, accounts: [m.id, ...senders, ...new Set(outs.map(t => t.to))], transfers: [...win.map(t => t.id), ...outs.map(t => t.id)], total: inTotal, count: senders.length });
    }
    return res;
  }

  async highRisk(ids) {
    return ids.filter(id => { const a = this.accounts.get(id), c = a && this.customers.get(a.customerId); return c && (c.risk === 'high' || c.pep === true); });
  }
  async upsertAlerts(alerts, { asOf, now }) {
    for (const a of alerts) {
      const prev = this.alerts.get(a.id);
      this.alerts.set(a.id, { ...a, id: a.id, status: prev?.status ?? 'open', firstDetectedAt: prev?.firstDetectedAt ?? now, lastDetectedAt: now, asOf });
    }
  }

  // what case consolidation needs to know about the data, as of a date
  rawAlerts() { return [...this.alerts.values()]; }
  consolidationContext(asOf) {
    const shared = kind => kind === 'phone' || kind === 'device';
    return {
      ownerOf: id => this.accounts.get(id)?.customerId ?? null,
      nameOf: id => this.customers.get(id)?.name ?? null,
      identsOf: cid => (this.identsOf.get(cid) ?? []).filter(i => i.since <= asOf && shared(this.identById.get(i.id).kind)).map(i => ({ id: i.id, kind: this.identById.get(i.id).kind, value: this.identById.get(i.id).value })),
      usersOf: iid => new Set((this.usersOf.get(iid) ?? []).filter(u => u.since <= asOf).map(u => u.customerId)).size
    };
  }

  // ---- alerts and cases ------------------------------------------------------------------------
  #owners(a) {
    const names = [...a.accounts.map(id => this.customers.get(this.accounts.get(id)?.customerId)?.name), ...a.customers.map(id => this.customers.get(id)?.name)];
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
      return { alert, decisions: this.decisions.filter(d => d.alertId === id).map(({ alertId, ...d }) => d), network: networkView(evidence, ids.map(i => this.customers.get(i))) };
    }
    const edges = alert.transfers.map(i => this.tById.get(i)).filter(Boolean).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
      .map(t => ({ id: t.id, source: t.from, target: t.to, amount: t.amount, at: t.at }));
    const nodes = [...new Set(edges.flatMap(e => [e.source, e.target]))].map(i => {
      const a = this.accounts.get(i), c = this.customers.get(a.customerId);
      return { id: i, kind: a.kind, openedAt: a.openedAt, owner: c?.name ?? null, risk: c?.risk ?? null, pep: c?.pep ?? null, country: c?.country ?? null };
    });
    return { alert, decisions: this.decisions.filter(d => d.alertId === id).map(({ alertId, ...d }) => d), nodes, edges };
  }
}
