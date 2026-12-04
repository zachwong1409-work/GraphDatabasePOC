// Typology thresholds and the engine-independent parts of detection (shaping, scoring, summaries).
// Both engines (Neo4j and the in-memory twin) return the same raw findings; everything here is shared.
export const DAY = 864e5;
export const HOUR = 36e5;

export const P = {
  // phase 1 - structuring: cash deposits just under the daily cash threshold, clustered in time.
  // limit = BNM's cash threshold report (CTR) trigger of RM25,000 per account per day (policy document AML/CFT/CPF and TFS for FIs,
  // issued 5 Feb 2024, para 21.3.1). Confirm it is still current before relying on it.
  limit: 25000, band: 0.8, windowMs: 7 * DAY, n: 5, total: 100000,
  // circular flow: money returns to its origin through 3-4 hops at about the same amount
  circleMin: 2000, circleMs: 14 * DAY, tol: 0.10,
  // layering: fast pass-through chain, each hop forwards nearly everything within a day
  passMin: 5000, passMs: 24 * HOUR, keep: 0.9,
  // mule: a young account gathers many senders, then forwards most of it on quickly
  weekMs: 7 * DAY, ageMs: 60 * DAY, muleSenders: 6, outMs: 72 * HOUR, share: 0.8,
  // phase 2 - hidden ownership: a listed person counts as beneficial owner above this effective share. BNM para 14A.9.6(a) says
  // "more than twenty-five percent", so exactly 25% does not qualify.
  uboMin: 0.25,
  // shared identifier ring: customers on one phone or device
  ringMin: 4
};

export const TYPOLOGIES = {
  structuring: { phase: 1, label: 'Structuring', blurb: 'Cash deposits just under the RM25,000 daily cash threshold, in a short window' },
  cycle: { phase: 1, label: 'Circular flow', blurb: 'Money returns to where it started, at about the same amount' },
  layering: { phase: 1, label: 'Layering chain', blurb: 'Large amount passed along account to account within hours' },
  mule: { phase: 1, label: 'Mule account', blurb: 'New account collects from many senders, forwards it on fast' },
  sanctions: { phase: 2, label: 'Sanctions exposure', blurb: 'Customer name matches the sanctions list, or the customer shares a phone or device with someone who does' },
  hidden_ownership: { phase: 2, label: 'Hidden ownership', blurb: 'A sanctioned or politically exposed person effectively owns 25% or more of a company through two or more layers' },
  id_ring: { phase: 2, label: 'Shared identifier ring', blurb: 'Four or more customers use the same phone or device' }
};
export const NETWORK = new Set(['sanctions', 'hidden_ownership', 'id_ring']);

export const sortUniq = a => [...new Set(a)].sort();
const myr = n => 'MYR ' + Math.round(n).toLocaleString('en-US');
const mask = v => '•••• ' + String(v).slice(-4);
const round4 = x => Math.round(x * 1e4) / 1e4;

export function alertId(typology, key) { return `AL-${typology}-${key}`; }

/** Normalise a raw engine finding into an alert candidate. */
export function shape(typology, f) {
  if (NETWORK.has(typology)) return shapeNetwork(typology, f);
  const accounts = sortUniq(f.accounts), transfers = sortUniq(f.transfers);
  const key = typology === 'cycle' ? accounts.join('+') : f.key;
  const total = Math.round(f.total * 100) / 100;
  const hops = typology === 'cycle' || typology === 'layering' ? f.transfers.length : null;
  const count = typology === 'structuring' || typology === 'mule' ? f.count : null;
  // subjects: the accounts the alert is about. The rest of `accounts` are counterparties (senders, destinations, cash).
  const subjects = typology === 'structuring' || typology === 'mule' ? [key] : accounts.filter(x => x !== 'CASH');
  return { id: alertId(typology, key), typology, key, accounts, subjects, customers: [], transfers, total, hops, count, effective: null, listName: null, evidence: null, risky: false };
}

function shapeNetwork(typology, f) {
  const edges = [], extra = new Map();
  let customers, hops = null, count = null, effective = null, risky = false;
  const listed = kind => extra.set(f.listId, { id: f.listId, type: 'listed', name: f.listName, sub: kind });
  const link = (source, target, label) => edges.push({ source, target, label });
  if (typology === 'sanctions') {
    const s = f.customers[f.customers.length - 1];
    customers = sortUniq(f.customers); hops = f.hops; listed('SANCTIONS');
    link(s, f.listId, 'name matches SANCTIONS');
    for (const i of [...f.idents].sort((a, b) => a.id.localeCompare(b.id))) {
      extra.set(i.id, { id: i.id, type: 'identifier', name: `${i.kind} ${mask(i.value)}`, sub: i.kind });
      link(f.customers[0], i.id, 'uses'); link(s, i.id, 'uses');
    }
  } else if (typology === 'hidden_ownership') {
    customers = sortUniq(f.chains.flatMap(c => c.ids)); hops = f.layers; effective = round4(f.effective); listed(f.listKind);
    const seen = new Set();
    for (const ch of f.chains) for (let k = 0; k < ch.ids.length - 1; k++) {
      const e = ch.ids[k] + '>' + ch.ids[k + 1];
      if (!seen.has(e)) { seen.add(e); link(ch.ids[k], ch.ids[k + 1], Math.round(ch.pcts[k] * 100) + '%'); }
    }
    link(f.customers[1], f.listId, `name matches ${f.listKind}`);
  } else {
    customers = sortUniq(f.customers); count = customers.length; risky = !!f.risky;
    extra.set(f.key, { id: f.key, type: 'identifier', name: `${f.kind} ${mask(f.value)}`, sub: f.kind });
    for (const c of customers) link(c, f.key, 'uses');
  }
  edges.sort((a, b) => (a.source + '>' + a.target).localeCompare(b.source + '>' + b.target));
  return { id: alertId(typology, f.key), typology, key: f.key, accounts: [], subjects: [], customers, transfers: [], total: null, hops, count, effective,
    listName: f.listName ?? null, risky, evidence: { edges, extra: [...extra.values()].sort((a, b) => a.id.localeCompare(b.id)) } };
}

export function summarise(a) {
  switch (a.typology) {
    case 'structuring': return `${a.count} cash deposits of ${myr(P.band * P.limit)} to ${myr(P.limit)} within ${P.windowMs / DAY} days, ${myr(a.total)} in all`;
    case 'cycle': return `${myr(a.total)} left an account and returned to it after ${a.hops} hops within ${P.circleMs / DAY} days`;
    case 'layering': return `${myr(a.total)} passed through ${a.hops} hops, each forwarded within ${P.passMs / HOUR} hours`;
    case 'mule': return `${a.count} senders paid ${myr(a.total)} into an account under ${P.ageMs / DAY} days old, then ${Math.round(P.share * 100)}%+ left within ${P.outMs / HOUR} hours`;
    case 'sanctions': return a.hops === 0 ? `Customer name matches ${a.listName} on the sanctions list`
      : `Shares a phone or device with ${a.listName}, who is on the sanctions list`;
    case 'hidden_ownership': {
      const who = a.evidence.extra.find(e => e.type === 'listed')?.sub === 'PEP' ? 'politically exposed' : 'sanctioned';
      return `${Math.round(a.effective * 100)}% effective ownership by ${who} ${a.listName} through ${a.hops} layers`;
    }
    case 'id_ring': return `${a.count} customers use the same ${a.evidence.extra[0].sub}`;
  }
}

export function scoreOf(a, risky) {
  const base = {
    structuring: 60 + Math.min(25, (a.count - P.n) * 5),
    cycle: 70 + Math.min(20, (a.hops - 3) * 5),
    layering: 65 + Math.min(25, (a.hops - 3) * 8),
    mule: 72 + Math.min(18, (a.count - P.muleSenders) * 3),
    sanctions: a.hops === 0 ? 100 : 85,
    hidden_ownership: 88 + Math.min(12, (a.hops - 2) * 4),
    id_ring: 60 + Math.min(25, (a.count - P.ringMin) * 5)
  }[a.typology];
  const bumps = a.typology !== 'sanctions' && a.typology !== 'hidden_ownership';
  return Math.min(100, base + (risky && bumps ? 10 : 0));
}
export const severityOf = s => (s >= 85 ? 'high' : s >= 70 ? 'medium' : 'low');

/** Evidence graph for a network alert: stored edges and extra nodes plus customer rows from the engine. */
export function networkView(evidence, customerRows) {
  const extraIds = new Set(evidence.extra.map(e => e.id));
  const nodes = customerRows.map(c => ({ id: c.id, type: c.type ?? 'person', name: c.name, sub: [c.country, c.type === 'company' ? 'company' : null, c.risk === 'high' ? 'high risk' : null, c.pep ? 'PEP' : null].filter(Boolean).join(' · '),
    flag: c.risk === 'high' ? 'risk' : c.pep ? 'pep' : null }));
  return { nodes: [...nodes, ...evidence.extra.map(e => ({ ...e, flag: e.type === 'listed' ? 'listed' : null }))], edges: evidence.edges, customerIds: evidence.edges.flatMap(e => [e.source, e.target]).filter(id => !extraIds.has(id)) };
}

/**
 * Run every typology on an engine and persist the alerts.
 * Engine contract: detections(asOf) -> {typology: rawFindings[]}, highRisk(ids), upsertAlerts(alerts, meta).
 */
export async function runDetection(engine, asOf, now = new Date().toISOString()) {
  const raw = await engine.detections(asOf);
  const byId = new Map();
  for (const typology of Object.keys(TYPOLOGIES)) {
    for (const f of raw[typology] ?? []) {
      const a = shape(typology, f), prev = byId.get(a.id);
      // a cycle is found once per rotation; keep one deterministically
      if (!prev || a.transfers.join() < prev.transfers.join()) byId.set(a.id, a);
    }
  }
  const alerts = [...byId.values()];
  const risky = new Set(await engine.highRisk(sortUniq(alerts.flatMap(a => a.accounts))));
  for (const a of alerts) {
    a.highRisk = NETWORK.has(a.typology) ? a.risky : a.accounts.some(x => risky.has(x));
    a.score = scoreOf(a, a.highRisk);
    a.severity = severityOf(a.score);
    a.summary = summarise(a);
  }
  alerts.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  await engine.upsertAlerts(alerts, { asOf, now });
  return alerts;
}

