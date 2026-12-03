// Dealer concentration signal. A dealer who keeps introducing applicants that turn out to be fraud, or that sit inside the same
// fraud network, deserves a relationship review. This is a statistical signal, not an accusation: a dealer can sit next to a
// ring by chance, and small dealers need more evidence than large ones. It uses only what the lender knows (confirmed fraud,
// shared identifiers, graph scores at submission), never the hidden labels used to grade the demo.
export const DEALER_PARAMS = { minConfirmed: 3, pStrong: 0.01, pWeak: 0.05, referralLift: 2, minReferred: 10, repeatStrong: 10, repeatWeak: 6, reviewAt: 50, watchAt: 30 };

// P(X >= k) for X ~ Binomial(n, p)
export function binomTail(n, k, p) {
  if (k <= 0) return 1; if (p <= 0) return 0; if (p >= 1) return 1;
  let pmf = Math.pow(1 - p, n), cdf = pmf;                     // P(X <= 0)
  for (let i = 1; i < k; i++) { pmf *= ((n - i + 1) / i) * (p / (1 - p)); cdf += pmf; }
  return Math.max(0, Math.min(1, 1 - cdf));
}

// pit: Map(applicationId -> graph score at submission). reviewAt: score at which an application is referred.
export function analyseDealers(ds, pit, reviewAt, P = DEALER_PARAMS) {
  const par = new Map(ds.apps.map(a => [a.id, a.id])), first = new Map();
  const find = x => { while (par.get(x) !== x) { par.set(x, par.get(par.get(x))); x = par.get(x); } return x; };
  for (const a of ds.apps) for (const f of ['phone', 'device', 'bank']) { const k = a[f].id; if (first.has(k)) par.set(find(a.id), find(first.get(k))); else first.set(k, a.id); }
  const comps = new Map();
  for (const a of ds.apps) { const r = find(a.id); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(a); }
  const fraudNet = a => { const c = comps.get(find(a.id)); return c.length >= 3 && c.some(x => x.fraud); };

  const N = ds.apps.length, F = ds.apps.filter(a => a.fraud).length, R = pit ? ds.apps.filter(a => (pit.get(a.id) ?? 0) >= reviewAt).length : null;
  const rows = ds.dealers.map(d => {
    const A = ds.apps.filter(a => a.dealer.id === d.id), n = A.length, conf = A.filter(a => a.fraud).length;
    const p0 = (F - conf) / (N - n), pv = binomTail(n, conf, p0);                  // portfolio rate excluding this dealer
    const referred = pit ? A.filter(a => (pit.get(a.id) ?? 0) >= reviewAt).length : null, p0r = pit ? (R - referred) / (N - n) : null;
    const perNet = new Map(); for (const a of A.filter(fraudNet)) perNet.set(find(a.id), (perNet.get(find(a.id)) ?? 0) + 1);
    const topNet = Math.max(0, ...perNet.values()), netSizes = [...perNet.keys()].map(k => comps.get(k).length);
    const signals = [], add = (key, points, text) => signals.push({ key, points, text });
    if (conf >= P.minConfirmed && pv <= P.pStrong) add('fraud_lift', 40, `${conf} confirmed fraud cases from ${n} applications, ${(conf / n * 100).toFixed(1)}% against ${(p0 * 100).toFixed(1)}% at other dealers (chance of this by luck: ${pv < 0.001 ? 'under 0.1%' : (pv * 100).toFixed(1) + '%'})`);
    else if (conf >= P.minConfirmed && pv <= P.pWeak) add('fraud_lift', 20, `${conf} confirmed fraud cases from ${n} applications, ${(conf / n * 100).toFixed(1)}% against ${(p0 * 100).toFixed(1)}% at other dealers (chance of this by luck: ${(pv * 100).toFixed(1)}%)`);
    if (pit && referred >= P.minReferred && p0r > 0 && referred / n >= P.referralLift * p0r) add('referral_share', 30, `${referred} applications referred by the graph at submission, ${(referred / n * 100).toFixed(1)}% against ${(p0r * 100).toFixed(1)}% at other dealers`);
    if (topNet >= P.repeatStrong) add('repeat_network', 20, `${topNet} applications from one fraud-linked network came through this dealer`);
    else if (topNet >= P.repeatWeak) add('repeat_network', 10, `${topNet} applications from one fraud-linked network came through this dealer`);
    const score = signals.reduce((s, x) => s + x.points, 0);
    return { id: d.id, label: d.label, name: d.value, apps: n, confirmed: conf, rate: conf / n, otherRate: p0, pValue: pv, referred, referredShare: referred == null ? null : referred / n, inFraudNetworks: [...perNet.values()].reduce((s, x) => s + x, 0), biggestNetworkShare: topNet, networks: perNet.size, networkSizes: netSizes, score, level: score >= P.reviewAt ? 'review' : score >= P.watchAt ? 'watch' : 'normal', signals };
  }).sort((a, b) => b.score - a.score || b.rate - a.rate);

  // grade against the demo's hidden labels (never used above)
  const truth = new Map(); for (const a of ds.apps) if (a.ring) truth.set(a.dealer.id, (truth.get(a.dealer.id) ?? 0) + 1);
  const servingRings = [...truth.entries()].filter(([, c]) => c >= 10).map(([id]) => id), flagged = rows.filter(r => r.level !== 'normal').map(r => r.id);
  return { rows, portfolio: { apps: N, confirmed: F, rate: F / N, referred: R }, params: P,
    check: { dealers: rows.length, servingRings: servingRings.length, flagged: flagged.length, flaggedServingRings: flagged.filter(i => servingRings.includes(i)).length, flaggedOthers: flagged.filter(i => !servingRings.includes(i)).length,
      missed: rows.filter(r => servingRings.includes(r.id) && r.level === 'normal').map(r => r.label) } };
}
