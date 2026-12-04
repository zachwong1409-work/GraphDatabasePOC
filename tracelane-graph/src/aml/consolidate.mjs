// Alert consolidation: alerts about the same real-world customers, accounts or shared phones and devices become one case.
//
// Strong links (group on these):  the same customer, the same subject account, the same phone or device.
// Weak links (shown as context, never grouped on):  a shared counterparty account (a sender, a destination, cash), and any entity
// that touches too many alerts, because an entity everyone shares (a payroll company, a branch phone) would glue unrelated alerts
// into one giant case. The limits below are starting values for this synthetic data, not tuned or validated on a bank's alerts.
// Pure function of its inputs: no engine is needed, so the same rules can run on Aura later.
import { severityOf } from './detect.mjs';

export const C = { hubAlerts: 8, hubUsers: 6, typologyBonus: 5 };
const mask = v => '•••• ' + String(v).slice(-4);

/** The customers and subject accounts an alert involves. A big shared-identifier ring is a hub: its members are not involved for grouping. */
export function involved(a, ctx, params = C) {
  const cust = new Set(a.customers), subjects = a.subjects ?? [];
  if (a.typology === 'id_ring' && a.count > params.hubUsers) cust.clear();
  for (const id of subjects) { const o = ctx.ownerOf(id); if (o) cust.add(o); }
  return { customers: [...cust].sort(), subjects: [...subjects].sort() };
}

/**
 * Step 1: the strong-link keys of every alert, from engine data held in memory.
 * alerts: engine alerts with accounts, subjects, customers, evidence.
 * ctx: { ownerOf(accountId), nameOf(customerId), identsOf(customerId) -> [{id,kind,value}], usersOf(identId) -> number of customers }
 * Returns { keysOf: Map(alertId -> Set(key)), label: Map(key -> {key, kind, text}) }. The same shape can come from a Neo4j query.
 */
export function buildKeys(alerts, ctx, params = C) {
  const label = new Map(), keysOf = new Map(), dropped = new Map();
  const want = (key, kind, text) => { if (!label.has(key)) label.set(key, { key, kind, text }); return key; };
  for (const a of alerts) {
    const keys = new Set(), cust = new Set(a.customers);
    // a big shared-identifier ring is itself a hub: its members are not linked to other alerts just for being in it
    if (a.typology === 'id_ring' && a.count > params.hubUsers) cust.clear();
    for (const id of a.subjects ?? []) { keys.add(want('A:' + id, 'account', id)); const o = ctx.ownerOf(id); if (o) cust.add(o); }
    for (const c of cust) {
      keys.add(want('C:' + c, 'customer', ctx.nameOf(c) ?? c));
      for (const i of ctx.identsOf(c)) keys.add(want('I:' + i.id, i.kind, `${i.kind} ${mask(i.value)}`));
    }
    if (!(a.typology === 'id_ring' && a.count > params.hubUsers)) for (const e of a.evidence?.extra ?? []) if (e.type === 'identifier') keys.add(want('I:' + e.id, e.sub, e.name));
    // an identifier shared by many customers is a hub from the start, whatever the alert count
    for (const k of [...keys]) if (k.startsWith('I:') && ctx.usersOf(k.slice(2)) > params.hubUsers) { keys.delete(k); (dropped.get(k) ?? dropped.set(k, new Set()).get(k)).add(a.id); }
    keysOf.set(a.id, keys);
  }
  return { keysOf, label, dropped };
}

/** Step 2: group alerts that share a strong key. Pure: only alerts, keys and counterparties are needed. splits: alert ids never grouped. */
export function groupKeys(alerts, { keysOf, label, dropped = new Map() }, { splits = new Set(), params = C } = {}) {
  const byKey = new Map();
  for (const a of alerts) if (!splits.has(a.id)) for (const k of keysOf.get(a.id) ?? []) (byKey.get(k) ?? byKey.set(k, []).get(k)).push(a.id);
  const hubs = [...dropped].filter(([, ids]) => ids.size >= 2).map(([k, ids]) => ({ ...label.get(k), alerts: ids.size })), parent = new Map(alerts.map(a => [a.id, a.id]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (x, y) => { const rx = find(x), ry = find(y); if (rx !== ry) parent.set(rx < ry ? ry : rx, rx < ry ? rx : ry); };
  for (const [k, ids] of byKey) {
    if (ids.length < 2) continue;
    if (ids.length > params.hubAlerts) { hubs.push({ ...label.get(k), alerts: ids.length }); continue; }
    for (const id of ids.slice(1)) union(ids[0], id);
  }
  const groups = new Map();
  for (const a of alerts) { const r = find(a.id); (groups.get(r) ?? groups.set(r, []).get(r)).push(a); }
  const hubKeys = new Set(hubs.map(h => h.key));
  const cases = [], standalone = [];
  for (const members of groups.values()) {
    if (members.length < 2) { standalone.push(members[0].id); continue; }
    members.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
    const ids = members.map(m => m.id), set = new Set(ids), why = [];
    for (const [k, list] of byKey) { const inCase = list.filter(i => set.has(i)); if (inCase.length >= 2 && !hubKeys.has(k)) why.push({ ...label.get(k), alerts: inCase }); }
    why.sort((x, y) => y.alerts.length - x.alerts.length || x.key.localeCompare(y.key));
    // weak context: counterparty accounts that appear in two or more member alerts but were not grouped on
    const cp = new Map();
    for (const m of members) for (const acc of m.accounts) if (acc !== 'CASH' && !(m.subjects ?? []).includes(acc)) (cp.get(acc) ?? cp.set(acc, new Set()).get(acc)).add(m.id);
    const weak = [...cp].filter(([, s]) => s.size >= 2).map(([acc, s]) => ({ key: 'X:' + acc, kind: 'counterparty', text: acc, alerts: [...s].sort() })).sort((x, y) => x.key.localeCompare(y.key));
    const types = [...new Set(members.map(m => m.typology))].sort(), top = members[0].score;
    const score = Math.min(100, top + params.typologyBonus * (types.length - 1));
    const customers = [...new Set(members.flatMap(m => [...(keysOf.get(m.id) ?? [])].filter(k => k.startsWith('C:')).map(k => label.get(k).text)))].sort();
    cases.push({ id: 'CS-' + [...ids].sort()[0], alerts: ids, typologies: types, score, severity: severityOf(score), customers, largestAmount: Math.max(0, ...members.map(m => m.total ?? 0)) || null,
      why, weak });
  }
  cases.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
  return { cases, standalone: standalone.sort(), hubs, params };
}

/** Both steps with in-memory engine data. */
export const consolidate = (alerts, ctx, opts = {}) => groupKeys(alerts, buildKeys(alerts, ctx, opts.params ?? C), opts);
