import { graphScore, finalDecision, ruleCheck, narrate, REVIEW_AT } from './decision.mjs';

// One application, one point in time -> everything the graph knows about it.
export async function assess(graph, app, asOf) {
  const [paths, cl, own] = await Promise.all([graph.fraudPaths(app.id, asOf), graph.cluster(app.id, asOf), graph.ownShares(app.id, asOf)]);
  const signals = {
    fraud: paths.map(p => ({ id: p.id, name: p.name, hops: p.hops, weak: p.weak, path: p.path })),
    cluster: { size: cl.size, confirmed: cl.confirmedOthers ?? cl.confirmed, ids: cl.ids },
    dense: { entities: cl.denseEntities },
    own
  };
  const graphResult = graphScore(signals);
  const rules = ruleCheck(app);
  const decision = finalDecision(rules, graphResult);
  const best = graphResult.best;
  return { id: app.id, asOf, rules, graph: graphResult, decision, signals,
    nearestFraudHops: signals.fraud.length ? Math.min(...signals.fraud.map(f => f.hops)) : null,
    story: best ? narrate(best.path) : null };
}

async function pool(items, size, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    for (;;) { const i = next++; if (i >= items.length) return; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// Union-find over strong-identifier links: connected groups of 4+ applications are rings.
export function findRings(pairs, appIds) {
  const parent = new Map();
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const id of appIds) parent.set(id, id);
  for (const { a, b } of pairs) { if (!parent.has(a) || !parent.has(b)) continue; const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); }
  const groups = new Map();
  for (const id of appIds) { const r = find(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); }
  const rings = [...groups.values()].filter(g => g.length >= 4).sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
  const ringOf = new Map();
  rings.forEach((g, i) => g.forEach(id => ringOf.set(id, 'NET-' + String(i + 1).padStart(2, '0'))));
  return { rings, ringOf };
}

export async function runAnalysis(graph, ds, { concurrency = 8, onProgress = () => {} } = {}) {
  const byId = new Map(ds.apps.map(a => [a.id, a]));
  const candidates = await graph.candidates();
  const pairs = await graph.strongPairs();
  const { ringOf, rings } = findRings(pairs, ds.apps.map(a => a.id));
  let done = 0;
  const results = await pool(candidates, concurrency, async id => {
    const app = byId.get(id);
    const [now, pit] = await Promise.all([assess(graph, app, ds.asOf), assess(graph, app, app.submittedAt)]);
    onProgress(++done, candidates.length);
    return { id, now, pit };
  });
  const scores = new Map(results.map(r => [r.id, r]));
  const rows = ds.apps.map(a => {
    const r = scores.get(a.id);
    return { id: a.id, score: r?.now.graph.score ?? 0, pit: r?.pit.graph.score ?? 0, hops: r?.now.nearestFraudHops ?? null,
      decision: r?.now.decision.decision ?? ruleCheck(a).decision, ring: ringOf.get(a.id) ?? null };
  });
  await graph.writeScores(rows);
  const detail = rings.map((g, i) => describeRing('NET-' + String(i + 1).padStart(2, '0'), g, byId, new Map(rows.map(r => [r.id, r.pit]))));
  return { rows, backtest: backtest(ds, rows), rings: detail };
}

export function backtest(ds, rows) {
  const pit = new Map(rows.map(r => [r.id, r.pit]));
  const passed = ds.apps.filter(a => ruleCheck(a).decision === 'approve');
  const fraud = passed.filter(a => a.isFraud), legit = passed.filter(a => !a.isFraud);
  const caught = fraud.filter(a => pit.get(a.id) >= REVIEW_AT), falseRef = legit.filter(a => pit.get(a.id) >= REVIEW_AT);
  const lead = caught.filter(a => a.fraudConfirmedAt).map(a => (Date.parse(a.fraudConfirmedAt) - Date.parse(a.submittedAt)) / 86400000).sort((x, y) => x - y);
  const sum = xs => xs.reduce((s, a) => s + a.amount, 0);
  const lone = fraud.filter(a => a.segment === 'lone_fraud');
  const byRing = ds.rings.map(r => {
    const m = r.members.map(id => ds.apps.find(a => a.id === id)).filter(a => ruleCheck(a).decision === 'approve');
    return { id: r.id, name: r.name, passedRules: m.length, caught: m.filter(a => pit.get(a.id) >= REVIEW_AT).length };
  });
  return {
    rulesApprovedTotal: passed.length, fraudPassedRules: fraud.length, caughtByGraph: caught.length,
    recall: fraud.length ? caught.length / fraud.length : 0,
    legitPassedRules: legit.length, falseReferrals: falseRef.length, falseReferralRate: legit.length ? falseRef.length / legit.length : 0,
    exposureCaught: sum(caught), exposureMissed: sum(fraud) - sum(caught),
    medianLeadDays: lead.length ? Math.round(lead[Math.floor(lead.length / 2)]) : null,
    missedLoneFraud: lone.length, byRing, threshold: REVIEW_AT
  };
}

// What the referral threshold would have done on submission day, for every threshold from 5 to 100.
// Same population and scores as backtest(); only the cut-off moves.
export function sweep(ds, rows, step = 5) {
  const pit = new Map(rows.map(r => [r.id, r.pit]));
  const passed = ds.apps.filter(a => ruleCheck(a).decision === 'approve');
  const fraud = passed.filter(a => a.isFraud), legit = passed.filter(a => !a.isFraud);
  const sum = xs => xs.reduce((s, a) => s + a.amount, 0);
  const points = [];
  const ts = new Set([REVIEW_AT]); for (let t = step; t <= 100; t += step) ts.add(t);
  for (const t of [...ts].sort((a, b) => a - b)) {
    const c = fraud.filter(a => (pit.get(a.id) ?? 0) >= t), f = legit.filter(a => (pit.get(a.id) ?? 0) >= t);
    points.push({ t, caught: c.length, falseReferrals: f.length, referrals: c.length + f.length, exposureCaught: sum(c) });
  }
  return { points, fraudPassed: fraud.length, legitPassed: legit.length, exposureFraud: sum(fraud), threshold: REVIEW_AT };
}

// Plain-language description of a detected ring plus its detection timeline.
export function describeRing(id, memberIds, byId, pit) {
  const apps = memberIds.map(x => byId.get(x)).sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  const use = (field) => { const m = new Map(); for (const a of apps) m.set(a[field].id, (m.get(a[field].id) ?? 0) + 1); return [...m.values()].filter(n => n >= 2); };
  const banks = use('bank'), devices = use('device'), phones = use('phone');
  const maxShare = Math.max(0, ...banks, ...devices, ...phones);
  let typology = 'Applicants linked by reused identifiers';
  if (banks.some(n => n >= apps.length * 0.5)) typology = 'Many unrelated applicants paid out to one bank account';
  else if (maxShare <= 3 && apps.length >= 8) typology = 'Relay chain: each applicant hands one identifier to the next';
  else if (devices.length >= 3) typology = 'Devices reused across identities';
  const flagged = apps.find(a => (pit.get(a.id) ?? 0) >= REVIEW_AT);
  const confirmedAt = apps.map(a => a.fraudConfirmedAt).filter(Boolean).sort()[0] ?? null;
  const after = flagged ? apps.filter(a => a.submittedAt > flagged.submittedAt && ruleCheck(a).decision === 'approve') : [];
  return { id, size: apps.length, typology, first: apps[0].submittedAt, last: apps.at(-1).submittedAt,
    flaggedAt: flagged?.submittedAt ?? null, flaggedApp: flagged?.id ?? null, firstConfirmedAt: confirmedAt,
    afterFlag: { count: after.length, exposure: after.reduce((s, a) => s + a.amount, 0) }, members: apps.map(a => a.id) };
}
