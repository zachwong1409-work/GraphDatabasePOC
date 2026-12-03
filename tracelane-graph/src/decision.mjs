// Decision logic shared by every engine. The graph engines only supply *signals*; scoring is here so
// that Neo4j and the in-memory twin can be compared answer-for-answer.
export const HUB_LIMIT = 15;            // weak identifiers (address, employer) used by more applications than this are ignored
export const MAX_FRAUD_HOPS = 4;        // application-to-application hops searched for confirmed fraud
export const CLUSTER_HOPS = 3;          // neighbourhood used for ring-density signals
export const REVIEW_AT = 55;            // graph score at which an application is referred
export const STRONG_REL = ['USES_PHONE', 'USES_DEVICE', 'PAYS_FROM'];
export const WEAK_REL = ['LIVES_AT', 'WORKS_AT'];
export const LINK_REL = [...STRONG_REL, ...WEAK_REL];
export const REL_LABEL = { USES_PHONE: 'phone', USES_DEVICE: 'device', PAYS_FROM: 'bank account', LIVES_AT: 'address', WORKS_AT: 'employer' };

const POLICY = { minIncome: 2500, maxTerm: 84, maxLtv: 0.9, maxDsr: 0.45, apr: 0.06 };
export const policy = POLICY;

export function ruleCheck(a) {
  const principal = a.price - a.down, r = POLICY.apr / 12;
  const instalment = a.term > 0 ? principal * r / (1 - Math.pow(1 + r, -a.term)) : Infinity;
  const dsr = a.income > 0 ? (a.commitments + instalment) / a.income : Infinity;
  const ltv = a.price > 0 ? principal / a.price : Infinity;
  const checks = [
    { name: 'Minimum income', ok: a.income >= POLICY.minIncome, value: 'MYR ' + a.income.toLocaleString('en-MY'), limit: 'at least MYR ' + POLICY.minIncome.toLocaleString('en-MY') },
    { name: 'Debt-service ratio', ok: dsr <= POLICY.maxDsr, value: (dsr * 100).toFixed(0) + '%', limit: 'at most ' + POLICY.maxDsr * 100 + '%' },
    { name: 'Loan-to-value', ok: ltv <= POLICY.maxLtv, value: (ltv * 100).toFixed(0) + '%', limit: 'at most ' + POLICY.maxLtv * 100 + '%' },
    { name: 'Term', ok: a.term <= POLICY.maxTerm, value: a.term + ' months', limit: 'at most ' + POLICY.maxTerm + ' months' }
  ];
  return { decision: checks.every(c => c.ok) ? 'approve' : 'decline', instalment: Math.round(instalment), dsr, ltv, checks };
}

const BASE = { 1: 70, 2: 55, 3: 40, 4: 28 };
const WEAK_PENALTY = 20;

// signals: { fraud: [{id,name,hops,weak,path}], cluster: {size, confirmed}, dense: {entities}, own: [{rel,entity,label,others}] }
export function graphScore(signals) {
  const parts = [];
  let best = null;
  for (const f of signals.fraud) {
    const pts = Math.max(0, (BASE[f.hops] ?? 0) - WEAK_PENALTY * f.weak);
    if (!best || pts > best.pts) best = { ...f, pts };
  }
  if (best && best.pts > 0) {
    const strongOnly = best.weak === 0;
    parts.push({ key: 'fraud_path', points: best.pts,
      text: (best.hops === 1 ? 'Shares an identifier directly with' : 'Connected through ' + best.hops + ' linked applications to') +
        ' confirmed fraud ' + best.id + (strongOnly ? '' : ' (weakened: the route crosses an address or employer link)') });
  }
  const confirmed = signals.cluster.confirmed;
  if (confirmed >= 2) parts.push({ key: "multi_fraud", points: Math.min(15, 5 * (confirmed - 1)),
    text: confirmed + ' confirmed fraud cases sit in this applicant’s connected network' });
  const others = signals.cluster.size - 1, d = signals.dense.entities;
  if (others >= 3 && d >= 3) parts.push({ key: 'dense_ring', points: Math.min(60, 25 + 10 * (others - 3)),
    text: 'Part of a tight network: ' + others + ' other applications linked through ' + d + ' shared phones, devices or bank accounts' });
  const strongShared = signals.own.filter(o => STRONG_REL.includes(o.rel) && o.others >= 1);
  if (strongShared.length) parts.push({ key: 'shared_id', points: Math.min(12, 4 * strongShared.length),
    text: 'Reuses ' + strongShared.map(o => o.label).slice(0, 3).join(', ') + ' already seen on other applications' });
  const score = Math.min(100, parts.reduce((s, p) => s + p.points, 0));
  return { score, parts, best };
}

export function finalDecision(rules, graph) {
  if (rules.decision === 'decline') return { decision: 'decline', by: 'rules', summary: 'Declined by credit policy.' };
  if (graph.score >= REVIEW_AT) return { decision: 'refer', by: 'graph', summary: 'Passes credit policy, but its relationships look like fraud.' };
  return { decision: 'approve', by: 'rules', summary: 'Passes credit policy and no concerning relationships found.' };
}

// "Aiman → shares Device DV-1 → Farah → shares Acct 1234 → Zul (confirmed fraud)"
export function narrate(path) {
  if (!path) return '';
  const out = [];
  const byId = new Map(path.nodes.map(n => [n.id, n]));
  path.nodes.forEach((n, i) => {
    if (n.kind === 'LoanApp') out.push(n.label + (n.fraud ? ' (confirmed fraud)' : ''));
    else out.push('shared ' + n.label);
  });
  return out.join(' → ');
}
