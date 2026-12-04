// Deterministic synthetic bank: ordinary customers plus planted AML typologies and look-alike decoys.
// `truth` lists what the detections should find (decoy: true entries must NOT raise an alert).
import { DAY, HOUR, sortUniq } from './detect.mjs';

export const END = Date.UTC(2026, 11, 1);
/** Order-insensitive, punctuation-insensitive name key: "Volkov, Dmitri" and "Dmitri Volkov" match. */
export const norm = s => s.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const FIRST = ['Aiman', 'Siti', 'Wei Jie', 'Priya', 'Hafiz', 'Mei Ling', 'Arjun', 'Nurul', 'Daniel', 'Farah', 'Kok Wai', 'Lakshmi', 'Imran', 'Jia Hui', 'Ravi', 'Sofia', 'Zul', 'Hui Min', 'Kumar', 'Aisha'];
const LAST = ['Tan', 'Lim', 'Abdullah', 'Rahman', 'Wong', 'Nair', 'Ismail', 'Chong', 'Singh', 'Hassan', 'Lee', 'Ibrahim', 'Raj', 'Ng', 'Yusof'];
const COUNTRIES = ['MY', 'MY', 'MY', 'MY', 'MY', 'SG', 'ID', 'TH', 'CN'];

// scale multiplies the ordinary background (customers, accounts, transfers, addresses). Scale 1 is the original dataset, unchanged.
// Above 1 it also plants hub traps: entities everyone touches, which a sound grouping must not treat as a link.
export function generate(seed = 11, { scale = 1 } = {}) {
  const r = rng(seed), ri = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = a => a[Math.floor(r() * a.length)];
  const customers = [], accounts = [], transfers = [], truth = [];
  const money = x => Math.round(x * 100) / 100;
  let tn = 0, cn = 0, an = 0;
  const send = (from, to, amount, at) => transfers.push({ id: 'T' + String(++tn).padStart(6, '0'), from, to, amount: money(amount), at: Math.round(at) });
  const customer = (o = {}) => { const c = { id: 'CU-' + String(++cn).padStart(4, '0'), name: pick(FIRST) + ' ' + pick(LAST), country: pick(COUNTRIES), risk: 'low', pep: false, type: 'person', ...o }; customers.push(c); return c; };
  const account = (c, o = {}) => { const a = { id: 'AC-' + String(++an).padStart(4, '0'), customerId: c.id, kind: 'retail', openedAt: END - ri(240, 2000) * DAY, ...o }; accounts.push(a); return a.id; };
  const fresh = (o = {}, ao = {}) => account(customer(o), ao);
  const plant = (typology, key, decoy = false, note = '') => truth.push({ typology, key, decoy, note });

  // --- ordinary customers --------------------------------------------------------------------
  const pool = [];
  for (let i = 0; i < 400 * scale; i++) {
    const x = r(), c = customer({ risk: x < 0.04 ? 'high' : x < 0.2 ? 'medium' : 'low', pep: x > 0.99 });
    pool.push(account(c)); if (r() < 0.3) pool.push(account(c));
  }
  accounts.push({ id: 'CASH', customerId: null, kind: 'cash', openedAt: END - 3000 * DAY });
  for (let i = 0; i < 6000 * scale; i++) {
    const from = pick(pool); let to = pick(pool); if (to === from) to = pool[(pool.indexOf(to) + 1) % pool.length];
    send(from, to, 20 + r() * r() * 1780, END - r() * 180 * DAY);
  }
  for (let i = 0; i < 900 * scale; i++) send('CASH', pick(pool), 100 + r() * 5900, END - r() * 180 * DAY);

  // a busy, old merchant: many senders but not a mule
  const shop = fresh({ name: 'Kopitiam Supplies Sdn Bhd', risk: 'low', type: 'company' });
  for (let i = 0; i < 45; i++) send(pick(pool), shop, 50 + r() * 850, END - 20 * DAY + r() * 5 * DAY);
  send(shop, pick(pool), 5200, END - 14 * DAY);

  // --- structuring -----------------------------------------------------------------------------
  const deposits = (acct, n, startDay, spanDays, lo, hi) => {
    for (let i = 0; i < n; i++) send('CASH', acct, ri(lo, hi), END - startDay * DAY + (i * spanDays / Math.max(1, n - 1)) * DAY + r() * 0.2 * DAY);
  };
  let s = fresh({ name: 'Rashid Karim', risk: 'high' }); deposits(s, 8, 45, 5.6, 21500, 24750); plant('structuring', s, false, '8 deposits in 6 days');
  s = fresh({ name: 'Nadia Foo' }); deposits(s, 6, 22, 3, 20500, 24500); plant('structuring', s, false, '6 deposits in 3 days');
  s = fresh({ name: 'Decoy four deposits' }); deposits(s, 4, 30, 3, 21500, 24750); plant('structuring', s, true, 'only 4 deposits');
  s = fresh({ name: 'Decoy slow deposits' }); deposits(s, 6, 60, 36, 21500, 24750); plant('structuring', s, true, 'spread over 36 days');

  // --- circular flows --------------------------------------------------------------------------
  const ring = (n, amount, startDay, gapH, shrink, owners = {}) => {
    const ids = Array.from({ length: n }, (_, i) => fresh(owners[i] ?? {}));
    for (let i = 0; i < n; i++) send(ids[i], ids[(i + 1) % n], amount * (1 - i * shrink), END - startDay * DAY + i * gapH * HOUR);
    return ids;
  };
  let ids = ring(3, 25000, 30, 40, 0.015, { 1: { risk: 'high' } }); plant('cycle', sortUniq(ids).join('+'));
  ids = ring(4, 18000, 12, 30, 0.015); plant('cycle', sortUniq(ids).join('+'));
  ids = ring(3, 25000, 40, 40, 0.4); plant('cycle', sortUniq(ids).join('+'), true, 'amounts shrink too much');
  ids = ring(3, 25000, 75, 8 * 24, 0.015); plant('cycle', sortUniq(ids).join('+'), true, 'takes 16 days');

  // --- layering chains -------------------------------------------------------------------------
  const chain = (n, amount, startDay, gapsH, factor, owners = {}) => {
    const ids = Array.from({ length: n }, (_, i) => fresh(owners[i] ?? {}));
    const src = fresh();
    send(src, ids[0], amount * 1.03, END - (startDay + 5) * DAY);
    let at = END - startDay * DAY, amt = amount;
    for (let i = 0; i < n - 1; i++) { send(ids[i], ids[i + 1], amt, at); amt *= factor; at += (gapsH[i] ?? 6) * HOUR; }
    return ids;
  };
  ids = chain(5, 60000, 18, [6, 8, 6], 0.98, { 2: { pep: true, risk: 'medium' } }); plant('layering', ids[0]);
  ids = chain(4, 35000, 9, [3, 9], 0.97); plant('layering', ids[0]);
  ids = chain(4, 40000, 50, [72, 72], 0.98); plant('layering', ids[0], true, 'hops are three days apart');

  // --- mule accounts ---------------------------------------------------------------------------
  const mule = (nSenders, firstDay, ageDays, outShare, nOut, risk) => {
    const m = fresh({ risk }, { openedAt: END - ageDays * DAY });
    const boss = Array.from({ length: nOut }, () => fresh());
    let total = 0;
    for (let i = 0; i < nSenders; i++) { const amt = ri(1500, 2500); total += amt; send(pick(pool), m, amt, END - firstDay * DAY + i * 8 * HOUR); }
    const last = END - firstDay * DAY + (nSenders - 1) * 8 * HOUR;
    boss.forEach((b, i) => send(m, b, (total * outShare) / nOut, last + (4 + i * 5) * HOUR));
    return m;
  };
  plant('mule', mule(8, 20, 25, 0.92, 2, 'high'));
  plant('mule', mule(6, 10, 15, 0.85, 3, 'low'));
  plant('mule', mule(4, 12, 20, 0.9, 2, 'low'), true, 'only 4 senders');

  transfers.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  // ===== phase 2: shared identifiers, ownership chains and watchlists ============================
  // Uses its own random stream so phase 1 data is unchanged. Everything planted is dated within the
  // last 150 days, so judging as of 200 days ago must find nothing.
  const r2 = rng(seed + 101), ri2 = (a, b) => a + Math.floor(r2() * (b - a + 1)), pick2 = a => a[Math.floor(r2() * a.length)];
  const identifiers = [], holdings = [], listed = [], phoneOf = new Map();
  let phone = 190000000, lst = 0;
  const ident = (customerId, kind, value, sinceDays) => identifiers.push({ customerId, id: `${kind}:${value}`, kind, value, since: END - sinceDays * DAY });
  const person = (name, o = {}) => {
    const c = customer({ ...(name ? { name } : {}), ...o }), p = '01' + String(++phone).padStart(9, '0');
    phoneOf.set(c.id, p); ident(c.id, 'phone', p, ri2(20, 140)); return c;
  };
  const company = name => customer({ name, type: 'company', country: 'MY' });
  const hold = (from, to, pct, sinceDays) => holdings.push({ from: from.id, to: to.id, pct, since: END - sinceDays * DAY });
  const list = (name, kind, country, sinceDays) => listed.push({ id: 'LST-' + String(++lst).padStart(3, '0'), name, nameKey: norm(name), list: kind, country, listedAt: END - sinceDays * DAY });

  // background: every existing customer has a phone; most have a device; addresses are shared by neighbours
  let dn = 0;
  for (const c of [...customers]) {
    const p = '01' + String(++phone).padStart(9, '0'); phoneOf.set(c.id, p);
    ident(c.id, 'phone', p, ri2(150, 900));
    if (r2() < 0.7) ident(c.id, 'device', 'DEV-' + String(++dn).padStart(5, '0'), ri2(150, 900));
    ident(c.id, 'address', 'ADDR-' + ri2(1, 200 * scale), ri2(150, 900));
  }
  const persons = customers.filter(c => c.type !== 'company');
  const bg = [];
  for (let i = 0; i < 20; i++) { const co = company(`Ordinary Trading ${i + 1} Sdn Bhd`); bg.push(co); hold(pick2(persons), co, Math.round((0.2 + r2() * 0.6) * 100) / 100, ri2(150, 900)); }
  for (let i = 0; i < 8; i++) hold(bg[i], bg[i + 10], 0.6, ri2(150, 900));

  // watchlist: unrelated foreign names, plus the planted ones below
  const F1 = ['Viktor', 'Ivan', 'Hamid', 'Karim', 'Nikolai', 'Sergei', 'Ali', 'Mahmoud', 'Pavel', 'Oleg'], F2 = ['Petrov', 'Sokolov', 'Nazari', 'Karimov', 'Orlov', 'Mansour', 'Rahimi', 'Zaitsev'];
  const seenF = new Set();
  while (listed.length < 40) { const n = `${pick2(F2)}, ${pick2(F1)}`; if (!seenF.has(n)) { seenF.add(n); list(n, pick2(['SANCTIONS', 'PEP']), pick2(['RU', 'IR', 'SY', 'KP']), ri2(30, 1500)); } }

  // sanctions exposure
  const s1 = person('Dmitri Volkov'); list('Volkov, Dmitri', 'SANCTIONS', 'RU', 150);
  plant('sanctions', s1.id, false, 'name matches the sanctions list');
  const lena = person('Lena Park'); ident(lena.id, 'phone', phoneOf.get(s1.id), 90);
  plant('sanctions', `${lena.id}<>${s1.id}`, false, 'shares a phone with a sanctioned person');
  const marta = person('Marta Ilves'); ident(s1.id, 'address', 'ADDR-S1', 100); ident(marta.id, 'address', 'ADDR-S1', 100);
  plant('sanctions', `${marta.id}<>${s1.id}`, true, 'shares only an address');
  const alexei = person('Alexei Volkov');
  plant('sanctions', alexei.id, true, 'similar surname, different first name');
  const s3 = person('Omar Haddad'); list('Haddad, Omar', 'SANCTIONS', 'SY', 20);
  plant('sanctions', s3.id, false, 'listed only 20 days ago');

  // hidden ownership
  const harbor = company('Harbor Holdings Ltd'), meridian = company('Meridian Trading Sdn Bhd'), nominee = person('Zul Karim');
  hold(s3, harbor, 0.7, 130); hold(nominee, harbor, 0.3, 130); hold(harbor, meridian, 0.8, 110);
  plant('hidden_ownership', `${meridian.id}:${s3.id}`, false, '56% through one intermediate company');
  const hajar = person('Hajar Idris'); list('Idris, Hajar', 'PEP', 'MY', 100);
  const [cA, cB, cC] = ['Alpha Ventures', 'Beta Capital', 'Gamma Estates'].map(n => company(n + ' Sdn Bhd'));
  hold(hajar, cA, 0.5, 120); hold(cA, cB, 0.9, 115); hold(cB, cC, 0.8, 110);
  plant('hidden_ownership', `${cB.id}:${hajar.id}`, false, '45% through two layers');
  plant('hidden_ownership', `${cC.id}:${hajar.id}`, false, '36% through three layers');
  const cX = company('Xylo Partners Sdn Bhd'), cY = company('Yield Works Sdn Bhd'), cV = company('Volkov Logistics Sdn Bhd');
  hold(s1, cX, 0.1, 100); hold(cX, cY, 1, 100);
  plant('hidden_ownership', `${cY.id}:${s1.id}`, true, 'only 10% effective');
  hold(s1, cV, 1, 100);
  plant('hidden_ownership', `${cV.id}:${s1.id}`, true, 'direct holding, not hidden');

  // shared identifier rings
  const sharers = (n, kind, value, sinceDays, riskyN = 0) => {
    for (let i = 0; i < n; i++) ident(person(null, i < riskyN ? { risk: 'high' } : {}).id, kind, value, sinceDays);
    return `${kind}:${value}`;
  };
  plant('id_ring', sharers(5, 'device', 'DEV-7741', 60, 2), false, '5 customers on one device');
  plant('id_ring', sharers(4, 'phone', '0123334444', 45), false, '4 customers on one phone');
  plant('id_ring', sharers(3, 'phone', '0125556666', 45), true, 'only 3 customers (a family)');
  plant('id_ring', sharers(6, 'address', 'ADDR-BLOCK9', 45), true, 'an address, not a phone or device');

  // ===== phase 3: one customer behind several alerts (for case consolidation) ===================
  // Faridah structures cash deposits, then passes money down a chain from the same account, and shares a phone with a sanctioned
  // person. Three alerts, one real-world story. Added last so everything planted before is unchanged.
  const far = person('Faridah Aziz'), fa = account(far);
  deposits(fa, 7, 14, 4, 21000, 24600); plant('structuring', fa, false, 'same customer as a layering chain and a shared phone');
  const fh = [fa, fresh(), fresh(), fresh()];
  [[0, 30000, 8], [1, 29100, 7.75], [2, 28227, 7.5]].forEach(([i, amt, d]) => send(fh[i], fh[i + 1], amt, END - d * DAY));
  plant('layering', fa, false, 'same customer as structuring and a shared phone');
  ident(far.id, 'phone', phoneOf.get(s1.id), 60);
  plant('sanctions', `${far.id}<>${s1.id}`, false, 'same customer as structuring and layering; shares a phone with a sanctioned person');
  // ===== phase 4 (scale above 1 only): hub traps =================================================
  // A payroll company pays salaries to a sixth of all customers, including the structuring subjects (a shared counterparty, never a link).
  // A branch phone is registered to nine customers, two of them structuring subjects (an identifier everyone shares, never a link).
  if (scale > 1) {
    const r4 = rng(seed + 303), pick4 = a => a[Math.floor(r4() * a.length)];
    const payroll = account(company('Mega Payroll Services Sdn Bhd'), { kind: 'business' });
    const structSubjects = truth.filter(t => t.typology === 'structuring' && !t.decoy && /^AC-/.test(t.key)).slice(0, 2).map(t => t.key);
    const payees = [...new Set([...structSubjects, ...pool.filter(() => r4() < 1 / 6)])];
    for (const acct of payees) send(payroll, acct, 2500 + Math.floor(r4() * 2000), END - (3 + r4() * 20) * DAY);
    const ownerOf = new Map(accounts.map(a => [a.id, a.customerId]));
    const sharers9 = [...structSubjects.map(a => ownerOf.get(a)), ...Array.from({ length: 7 }, () => ownerOf.get(pick4(pool)))];
    for (const cid of new Set(sharers9)) ident(cid, 'phone', '0129990000', 40);
    plant('id_ring', 'phone:0129990000', false, 'branch phone on nine customers: an alert, but a hub that must not glue other alerts together');
  }
  transfers.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));

  for (const c of customers) c.nameKey = norm(c.name);
  return { customers, accounts, transfers, identifiers, holdings, listed, truth, asOf: END, seed };
}
