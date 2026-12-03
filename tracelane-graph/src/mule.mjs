// Mule and AML network module. Synthetic accounts and transfers, a transparent account-level scorer, and a grouping step that
// turns related account alerts into one network case. Everything is fictional. `truth` is hidden ground truth used only to
// report how well the detector did; the detector never reads it.
import { groundingCheck, sha } from './narrative.mjs';

const DAY = 86400000, HOUR = 3600000;
export const PARAMS = {
  windowDays: 14,            // fan-in / fan-out look-back
  fanMin: 8,                 // distinct counterparties in the window
  passWithinHours: 48,       // an outflow counts as pass-through if it follows an inflow this closely
  passRatio: 0.8,
  minInflow: 5000,
  newAccountDays: 90,
  structuringLimit: 10000,   // synthetic internal review limit, not a statutory figure
  structuringBand: 0.9,      // transfers from 90% up to the limit
  structuringMin: 5,
  alertAt: 50,               // account alert
  linkAt: 30                 // accounts at or above this can be joined into a network case
};
const money = n => 'MYR ' + Math.round(n).toLocaleString('en-MY');
const iso = ms => new Date(ms).toISOString();
const ymd = ms => iso(ms).slice(0, 10);

function rng(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const FIRST = ['Aiman', 'Farah', 'Hafiz', 'Nurul', 'Syafiq', 'Aisyah', 'Imran', 'Siti', 'Haziq', 'Amirah', 'Wei Jie', 'Mei Ling', 'Jun Hao', 'Xin Yi', 'Kai Wen', 'Li Ying', 'Arun', 'Priya', 'Kumar', 'Divya', 'Suresh', 'Meena', 'Daniel', 'Sarah', 'Zul', 'Rina'];
const LAST = ['Rosli', 'Abdullah', 'Tan', 'Lim', 'Lee', 'Wong', 'Chong', 'Nair', 'Pillai', 'Krishnan', 'Ismail', 'Hassan', 'Yusof', 'Ahmad', 'Ong', 'Teo', 'Raj', 'Singh', 'Karim', 'Chua', 'Lau', 'Omar'];

// ------------------------------------------------------------------ synthetic data
export function generateMule(asOf, { seed = 11, background = 500 } = {}) {
  const r = rng(seed), ri = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = a => a[Math.floor(r() * a.length)];
  const end = Date.parse(asOf), start = end - 60 * DAY;
  const accounts = [], txns = []; let n = 0, t = 0;
  const acct = (o = {}) => { const id = 'ACC-' + String(++n).padStart(4, '0'); const a = { id, holder: pick(FIRST) + ' ' + pick(LAST), kind: 'retail', ageDays: ri(400, 3600), device: 'DV-' + id.slice(4), phone: '01' + ri(1, 9) + String(ri(0, 9999999)).padStart(7, '0'), truth: null, ...o }; accounts.push(a); return a; };
  const tx = (from, to, amount, at, channel = 'transfer') => { at = Math.min(end - 1, Math.max(start, at)); txns.push({ id: 'TX-' + String(++t).padStart(6, '0'), from, to, amount: Math.round(amount * 100) / 100, at, channel }); };
  const ext = (p, i) => 'EXT-' + p + '-' + String(i).padStart(3, '0');
  const when = () => start + r() * (end - start);

  // ordinary retail customers: salary in, spending out, the odd transfer to a friend
  const retail = Array.from({ length: background }, () => acct());
  for (const a of retail) {
    const emp = ext('EMP', ri(1, 6)), pay = ri(2500, 9000);
    for (const m of [0, 1]) tx(emp, a.id, pay, start + (m * 30 + ri(1, 3)) * DAY + ri(8, 10) * HOUR, 'salary');
    for (let i = 0; i < ri(8, 14); i++) tx(a.id, ext('SHOP', ri(1, 40)), ri(8, 400), when(), 'card');
    if (r() < 0.25) tx(a.id, pick(retail).id, ri(50, 800), when());
    if (r() < 0.04) tx(a.id, ext('RENT', ri(1, 20)), ri(1200, 3000), when(), 'rent');
  }
  for (let i = 0; i < 10; i++) { const a = retail[i * 2], b = retail[i * 2 + 1]; b.phone = a.phone; }   // families sharing a phone

  // decoys that look busy but are legitimate
  const payroll = acct({ kind: 'business', holder: 'Bayu Logistics Sdn Bhd', ageDays: 2200, truth: 'decoy' });
  for (const m of [0, 1]) { const day = start + (m * 30 + 24) * DAY; tx(ext('SPONSOR', 1), payroll.id, 180000, day, 'transfer'); for (const e of retail.slice(100, 145)) tx(payroll.id, e.id, ri(2200, 4800), day + ri(1, 5) * HOUR, 'salary'); }
  const merchant = acct({ kind: 'business', holder: 'Kencana Foods Sdn Bhd', ageDays: 1500, truth: 'decoy' });
  for (let i = 0; i < 260; i++) tx(ext('PAYER', ri(1, 220)), merchant.id, ri(6, 120), when(), 'card');
  for (let w = 1; w <= 7; w++) tx(merchant.id, ext('OWNER', 1), 1600 + ri(0, 900), start + w * 8 * DAY, 'transfer');
  const family = acct({ holder: 'Rina Karim', ageDays: 2500, truth: 'decoy' });
  for (let i = 1; i <= 9; i++) tx(ext('RELATIVE', i), family.id, ri(300, 700), start + 20 * DAY + i * DAY, 'transfer');

  // A. scam proceeds: many victims pay a few new accounts, which pass the money to collectors and out
  const mulesA = Array.from({ length: 6 }, () => acct({ ageDays: ri(12, 55), truth: 'ring-A' }));
  const collectors = Array.from({ length: 2 }, () => acct({ ageDays: ri(10, 40), truth: 'ring-A' }));
  mulesA[1].device = mulesA[0].device; mulesA[2].device = mulesA[0].device; mulesA[4].phone = mulesA[3].phone; collectors[1].device = mulesA[5].device;
  const exitsA = [ext('CRYPTO', 1), ext('REMIT', 2)];
  const out = [[], []];
  mulesA.forEach((m, mi) => {
    const base = end - ri(8, 28) * DAY, c = mi % 2;
    for (let w = 0; w < 3; w++) {       // victims pay in waves; each wave is forwarded to a collector within hours
      let got = 0; const at = base + w * 2 * DAY + ri(0, 6) * HOUR;
      for (let v = 0; v < ri(3, 5); v++) { const amt = ri(400, 5500); tx(ext('VICTIM', mi * 20 + w * 5 + v + 1), m.id, amt, at + v * HOUR); got += amt; }
      const fwd = at + 6 * HOUR + ri(2, 16) * HOUR; tx(m.id, collectors[c].id, got * (0.93 + r() * 0.05), fwd); out[c].push({ at: fwd, amt: got * 0.95 });
    }
  });
  collectors.forEach((c, ci) => { for (const o of out[ci]) tx(c.id, exitsA[ci], o.amt * 0.95, o.at + ri(3, 20) * HOUR, 'transfer'); });

  // B. layering chain: three sources, four accounts passing money down a line within hours
  const chain = Array.from({ length: 4 }, () => acct({ ageDays: ri(20, 60), truth: 'ring-B' }));
  chain[3].phone = chain[0].phone;
  for (let rep = 0; rep < 4; rep++) {
    const at = end - (24 - rep * 5) * DAY, amt = ri(16000, 24000);
    tx(ext('SOURCE', ri(1, 3)), chain[0].id, amt, at);
    for (let k = 0; k < 3; k++) tx(chain[k].id, chain[k + 1].id, amt * (0.97 - k * 0.01), at + (k + 1) * 3 * HOUR);
    tx(chain[3].id, ext('REMIT', 7), amt * 0.93, at + 14 * HOUR);
  }

  // C. structuring: one account receives large sums and fans them out in amounts just under the review limit
  const split = acct({ ageDays: ri(200, 400), truth: 'ring-C' });
  for (let k = 0; k < 3; k++) tx(ext('SOURCE', 9), split.id, 48000, end - (16 - k) * DAY);
  const bene = retail.slice(300, 314);
  bene.forEach((b, i) => tx(split.id, b.id, PARAMS.structuringLimit * (0.92 + r() * 0.075), end - (14 - Math.floor(i / 3)) * DAY + ri(1, 20) * HOUR));

  txns.sort((x, y) => x.at - y.at);
  return { asOf, accounts, txns, start, end };
}

// ------------------------------------------------------------------ detection
function maxDistinct(items, key, windowMs) {   // items sorted by time: { at, k }
  const counts = new Map(); let best = 0, lo = 0;
  for (let hi = 0; hi < items.length; hi++) {
    counts.set(items[hi].k, (counts.get(items[hi].k) ?? 0) + 1);
    while (items[hi].at - items[lo].at > windowMs) { const c = counts.get(items[lo].k) - 1; c ? counts.set(items[lo].k, c) : counts.delete(items[lo].k); lo++; }
    best = Math.max(best, counts.size);
  }
  return best;
}
function passThrough(ins, outs, withinMs) {   // first in, first out matching of outflows to recent inflows
  const q = []; let matched = 0, dwell = 0, i = 0;
  for (const o of outs) {
    while (i < ins.length && ins[i].at <= o.at) q.push({ ...ins[i++] });
    while (q.length && o.at - q[0].at > withinMs) q.shift();
    let left = o.amount;
    while (left > 0 && q.length) { const take = Math.min(left, q[0].amount); matched += take; dwell += take * (o.at - q[0].at); left -= take; q[0].amount -= take; if (q[0].amount <= 0.005) q.shift(); }
  }
  return { matched, hours: matched ? dwell / matched / HOUR : null };
}

export function analyseMule(data, P = PARAMS) {
  const byId = new Map(data.accounts.map(a => [a.id, a])), ins = new Map(), outs = new Map();
  for (const a of data.accounts) { ins.set(a.id, []); outs.set(a.id, []); }
  for (const x of data.txns) { if (ins.has(x.to)) ins.get(x.to).push(x); if (outs.has(x.from)) outs.get(x.from).push(x); }
  const win = P.windowDays * DAY, scored = new Map();

  for (const a of data.accounts) {
    const I = ins.get(a.id), O = outs.get(a.id), signals = [], add = (key, points, text) => signals.push({ key, points, text });
    const inTotal = I.reduce((s, x) => s + x.amount, 0), outTotal = O.reduce((s, x) => s + x.amount, 0);
    const fi = maxDistinct(I.map(x => ({ at: x.at, k: x.from })), 'k', win), fo = maxDistinct(O.map(x => ({ at: x.at, k: x.to })), 'k', win);
    if (fi >= P.fanMin) add('fan_in', fi >= 20 ? 30 : 25, `Received money from ${fi} different senders within ${P.windowDays} days`);
    if (fo >= P.fanMin) add('fan_out', 25, `Sent money to ${fo} different recipients within ${P.windowDays} days`);
    const pt = passThrough(I, O, P.passWithinHours * HOUR), ratio = inTotal ? pt.matched / inTotal : 0;
    if (inTotal >= P.minInflow && ratio >= P.passRatio) {
      add('pass_through', 35, `${Math.round(ratio * 100)}% of money received left the account within ${P.passWithinHours} hours`);
      if (pt.hours <= 24) add('fast_dwell', 10, `Money stayed in the account for ${Math.round(pt.hours)} hours on average`);
    }
    if (a.ageDays < P.newAccountDays && (fi >= P.fanMin || fo >= P.fanMin || ratio >= P.passRatio)) add('new_account', 15, `Account opened ${a.ageDays} days ago`);
    const low = P.structuringLimit * P.structuringBand, near = O.filter(x => x.amount >= low && x.amount < P.structuringLimit).sort((x, y) => x.at - y.at);
    let sBest = 0; for (let lo = 0, hi = 0; hi < near.length; hi++) { while (near[hi].at - near[lo].at > 7 * DAY) lo++; sBest = Math.max(sBest, hi - lo + 1); }
    if (sBest >= P.structuringMin) add('structuring', 30, `${sBest} transfers within 7 days, each between ${money(low)} and ${money(P.structuringLimit)}, just under the ${money(P.structuringLimit)} review limit`);
    if (a.kind === 'business') add('business', -30, 'Registered business account with a declared trading purpose');
    scored.set(a.id, { a, signals, base: signals.reduce((s, x) => s + x.points, 0), inTotal, outTotal, fi, fo, ratio });
  }
  // shared identity counts only when the other account is itself behaving oddly
  const byKey = new Map();
  for (const a of data.accounts) for (const k of ['device:' + a.device, 'phone:' + a.phone]) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(a.id); }
  const idLinks = [];
  for (const [k, ids] of byKey) if (ids.length > 1) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) idLinks.push({ a: ids[i], b: ids[j], what: k.startsWith('device') ? 'device' : 'phone' });
  for (const s of scored.values()) {
    const others = idLinks.filter(l => l.a === s.a.id || l.b === s.a.id).map(l => (l.a === s.a.id ? l.b : l.a)).filter(o => scored.get(o).base >= P.linkAt);
    if (others.length && s.base >= 15) s.signals.push({ key: 'shared_identity', points: 20, text: `Shares a device or phone with ${others.length} other account${others.length > 1 ? 's' : ''} that also show unusual activity` });
    s.score = Math.max(0, s.signals.reduce((x, y) => x + y.points, 0));
  }

  // group related accounts into networks: transfers or shared identity between accounts at or above linkAt
  const linkable = new Set([...scored.values()].filter(s => s.score >= P.linkAt).map(s => s.a.id)), parent = new Map([...linkable].map(i => [i, i]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { if (linkable.has(a) && linkable.has(b)) parent.set(find(a), find(b)); };
  for (const x of data.txns) union(x.from, x.to);
  for (const l of idLinks) union(l.a, l.b);
  const groups = new Map();
  for (const id of linkable) { const g = find(id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(id); }

  const nets = [];
  for (const ids of groups.values()) {
    const members = ids.map(i => scored.get(i)); if (!members.some(m => m.score >= P.alertAt)) continue;
    const set = new Set(ids), inside = data.txns.filter(x => set.has(x.from) && set.has(x.to)), inb = data.txns.filter(x => set.has(x.to) && !set.has(x.from)), outb = data.txns.filter(x => set.has(x.from) && !set.has(x.to));
    const sum = l => l.reduce((s, x) => s + x.amount, 0), group = (l, k) => { const m = new Map(); for (const x of l) { const e = m.get(x[k]) ?? { id: x[k], amount: 0, count: 0 }; e.amount += x.amount; e.count++; m.set(x[k], e); } return [...m.values()].sort((p, q) => q.amount - p.amount); };
    const sources = group(inb, 'from'), exits = group(outb, 'to'), tIn = sum(inb), tOut = sum(outb);
    const times = [...inb, ...inside, ...outb].map(x => x.at);
    const edges = [...group(inside.map(x => ({ ...x, key: x.from + '>' + x.to })), 'key').map(e => ({ from: e.id.split('>')[0], to: e.id.split('>')[1], amount: e.amount, count: e.count }))];
    nets.push({
      accounts: members.sort((x, y) => y.score - x.score).map(m => ({ id: m.a.id, holder: m.a.holder, kind: m.a.kind, ageDays: m.a.ageDays, score: m.score, alert: m.score >= P.alertAt, signals: m.signals, inTotal: Math.round(m.inTotal), outTotal: Math.round(m.outTotal) })),
      edges, identityLinks: idLinks.filter(l => set.has(l.a) && set.has(l.b)),
      inboundTotal: Math.round(tIn), inboundSources: sources.length, outboundTotal: Math.round(tOut), outboundDestinations: exits.length,
      retainedTotal: Math.round(Math.max(0, tIn - tOut)), retainedPct: tIn ? Math.max(0, Math.round((1 - tOut / tIn) * 100)) : 0, internalMoved: Math.round(sum(inside)),
      topExits: exits.slice(0, 5).map(e => ({ id: e.id, amount: Math.round(e.amount), count: e.count })), topSources: sources.slice(0, 3).map(e => ({ id: e.id, amount: Math.round(e.amount), count: e.count })),
      firstAt: ymd(Math.min(...times)), lastAt: ymd(Math.max(...times)), spanDays: Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / DAY)),
      truthLabels: [...new Set(members.map(m => m.a.truth).filter(Boolean))]
    });
  }
  nets.sort((x, y) => y.outboundTotal - x.outboundTotal);
  nets.forEach((n, i) => { n.id = 'NET-' + String(i + 1).padStart(3, '0'); n.size = n.accounts.length; n.maxScore = n.accounts[0].score; });

  // honest scoring against the hidden labels
  const mules = data.accounts.filter(a => a.truth && a.truth !== 'decoy'), flagged = [...scored.values()].filter(s => s.score >= P.alertAt);
  const caught = flagged.filter(s => s.a.truth && s.a.truth !== 'decoy'), decoyHit = flagged.filter(s => s.a.truth === 'decoy'), other = flagged.filter(s => !s.a.truth);
  const stats = {
    accounts: data.accounts.length, transfers: data.txns.length, days: Math.round((data.end - data.start) / DAY), flaggedAccounts: flagged.length, networks: nets.length,
    plantedMules: mules.length, plantedCaught: caught.length, decoys: data.accounts.filter(a => a.truth === 'decoy').length, decoysFlagged: decoyHit.length, otherFlagged: other.length,
    valueInNetworks: nets.reduce((s, n) => s + n.outboundTotal, 0)
  };
  return { nets, stats, params: P, scoreOf: id => scored.get(id)?.score ?? null };
}

// ------------------------------------------------------------------ suspicious transaction report draft
export function mulefacts(n, asOf) {
  return {
    id: n.id, asOf: asOf.slice(0, 10), size: n.size, firstAt: n.firstAt, lastAt: n.lastAt, spanDays: n.spanDays,
    inboundTotal: n.inboundTotal, inboundSources: n.inboundSources, outboundTotal: n.outboundTotal, outboundDestinations: n.outboundDestinations, retainedPct: n.retainedPct,
    alertedAccounts: n.accounts.filter(a => a.alert).length, linkedByIdentity: n.identityLinks.length,
    accounts: n.accounts.map(a => ({ id: a.id, holder: a.holder, kind: a.kind, ageDays: a.ageDays, score: a.score, signals: a.signals.filter(s => s.points > 0).map(s => s.text) })),
    topExits: n.topExits, topSources: n.topSources
  };
}
export function strDraft(f) {
  const lead = f.accounts.filter(a => a.score >= 50).slice(0, 6);
  const grounds = lead.map(a => `- ${a.id} (${a.holder}, score ${a.score}): ${a.signals.join('; ')}.`);
  const exits = f.topExits.map(e => `${e.id} (${money(e.amount)} in ${e.count} transfer${e.count === 1 ? '' : 's'})`).join(', ');
  const text = [
    `DRAFT SUSPICIOUS TRANSACTION REPORT. For review by the compliance officer. Not filed.`,
    `Network ${f.id}, reviewed as at ${f.asOf}.`,
    '',
    `Summary: ${f.alertedAccounts} of ${f.size} linked accounts were alerted. Between ${f.firstAt} and ${f.lastAt} (${f.spanDays} days) the network received ${money(f.inboundTotal)} from ${f.inboundSources} outside source${f.inboundSources === 1 ? '' : 's'} and sent ${money(f.outboundTotal)} to ${f.outboundDestinations} outside destination${f.outboundDestinations === 1 ? '' : 's'}. About ${f.retainedPct}% of the money received was still held in the network.`,
    f.linkedByIdentity ? `${f.linkedByIdentity} account pair${f.linkedByIdentity > 1 ? 's' : ''} share a device or phone number.` : '',
    '',
    'Grounds for suspicion:', ...grounds,
    '',
    f.topExits.length ? `Main destinations of funds: ${exits}.` : 'No funds left the network in the period.',
    '',
    'The pattern is consistent with accounts being used to receive and move money quickly on behalf of others. This draft states what the data shows and does not conclude intent. Customer contact and account action are for the compliance officer to decide, and the customer must not be told of this review.'
  ].filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
  return text;
}
export async function narrateMule(f, { generate = null } = {}) {
  let text = strDraft(f), provider = 'template', grounding = groundingCheck(text, f);
  if (generate) {
    try {
      const out = String(await generate(`Write a draft suspicious transaction report narrative for a compliance officer. Use ONLY these JSON facts. Do not add numbers, names or identifiers. Do not state intent or guilt.\n\nFACTS:\n${JSON.stringify(f)}`)).trim(), g = groundingCheck(out, f);
      if (g.ok && out.length > 80) { text = out; provider = 'model'; grounding = g; } else { provider = 'template (model output rejected)'; grounding = g; }
    } catch { provider = 'template (model unavailable)'; }
  }
  return { text, provider, grounding, factsHash: sha(JSON.stringify(f)) };
}
