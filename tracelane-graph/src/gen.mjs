// Deterministic synthetic portfolio: background applicants, benign look-alikes, and planted fraud rings.
// Everything here is fictional. `isFraud` is hidden ground truth used only for backtesting; the graph
// only ever learns about fraud through `fraud` + `fraudConfirmedAt` (a confirmed case, with a delay).
const DAY = 86400000;
export const START = Date.parse('2024-01-01T00:00:00Z');
export const DATA_END = Date.parse('2025-07-15T00:00:00Z');
export const DATA_AS_OF = new Date(DATA_END).toISOString();
const iso = ms => new Date(ms).toISOString();

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ['Aiman', 'Farah', 'Hafiz', 'Nurul', 'Syafiq', 'Aisyah', 'Imran', 'Siti', 'Haziq', 'Amirah', 'Wei Jie', 'Mei Ling',
  'Jun Hao', 'Xin Yi', 'Kai Wen', 'Li Ying', 'Arun', 'Priya', 'Kumar', 'Divya', 'Suresh', 'Meena', 'Daniel', 'Sarah', 'Zul', 'Rina'];
const LAST = ['Rosli', 'Abdullah', 'Tan', 'Lim', 'Lee', 'Wong', 'Chong', 'Nair', 'Pillai', 'Krishnan', 'Ismail', 'Hassan', 'Yusof',
  'Ahmad', 'Ong', 'Teo', 'Raj', 'Singh', 'Karim', 'Chua', 'Lau', 'Omar', 'Zainal', 'Fernandez'];
const STREET = ['Jalan Setia', 'Jalan Mawar', 'Jalan Perdana', 'Lorong Bunga', 'Jalan Damai', 'Persiaran Hijau', 'Jalan Kenanga', 'Jalan Bistari'];
const AREA = ['Shah Alam', 'Petaling Jaya', 'Subang Jaya', 'Johor Bahru', 'Georgetown', 'Ipoh', 'Kuching', 'Klang', 'Seremban', 'Kota Kinabalu'];
const WORD = ['Orion', 'Vertex', 'Mutiara', 'Sentosa', 'Cahaya', 'Delta', 'Harmoni', 'Pinnacle', 'Bayu', 'Nusa', 'Kencana', 'Axis', 'Lotus', 'Prima', 'Zenith', 'Aman'];
const KIND = ['Logistics', 'Trading', 'Engineering', 'Foods', 'Clinic', 'Holdings', 'Textiles', 'Printing', 'Solutions', 'Hardware', 'Travel', 'Realty'];
const BIG_EMPLOYERS = ['Nusantara Telecom', 'Pelita Bank', 'Selatan Retail Group', 'Kencana Airlines', 'Metro Hospitals', 'Gemilang Petroleum'];
const DEALERS = ['Northside Motors', 'Eastbank Auto', 'Sunrise Cars', 'Merdeka Auto', 'Harbour Motors', 'Kenanga Auto', 'Pioneer Wheels',
  'Lakeside Motors', 'Summit Auto', 'Central Autohaus', 'Bayview Cars', 'Orchard Motors'];

export function generate({ seed = 42, background = 3600 } = {}) {
  const rand = mulberry32(seed);
  const ri = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const used = new Set();
  const unique = make => { for (let n = 0; n < 1000; n++) { const v = make(); if (!used.has(v)) { used.add(v); return v; } } throw new Error('id space exhausted'); };
  const digits = n => Array.from({ length: n }, () => ri(0, 9)).join('');

  const entity = {
    phone: () => { const v = unique(() => '01' + ri(1, 9) + digits(7)); return { id: 'phone:' + v, kind: 'Phone', label: 'Phone •••• ' + v.slice(-4), value: v }; },
    device: () => { const v = unique(() => 'DV-' + ri(10000, 99999).toString(36).toUpperCase() + digits(2)); return { id: 'device:' + v, kind: 'Device', label: 'Device ' + v, value: v }; },
    bank: () => { const v = unique(() => 'MY' + digits(10)); return { id: 'bank:' + v, kind: 'BankAccount', label: 'Acct •••• ' + v.slice(-4), value: v }; },
    address: () => { const v = unique(() => ri(1, 98) + ' ' + pick(STREET) + ' ' + ri(1, 9) + ', ' + pick(AREA) + ' ' + digits(1)); return { id: 'addr:' + v, kind: 'Address', label: v, value: v }; }
  };
  const employerPool = new Map();
  const employer = (big = false) => {
    const name = big ? pick(BIG_EMPLOYERS) : pick(WORD) + ' ' + pick(KIND) + ' ' + ri(1, 120) + ' Sdn Bhd';
    if (!employerPool.has(name)) employerPool.set(name, { id: 'emp:' + name, kind: 'Employer', label: name, value: name });
    return employerPool.get(name);
  };
  const dealers = DEALERS.map((n, i) => ({ id: 'dealer:D-' + String(i + 1).padStart(2, '0'), kind: 'Dealership', label: 'D-' + String(i + 1).padStart(2, '0') + ' ' + n, value: n }));
  const pickDealer = () => pick(dealers);
  const person = surname => ({ first: pick(FIRST), last: surname ?? pick(LAST) });

  const profile = fraudish => {
    if (fraudish) {
      const income = ri(65, 120) * 100, price = ri(60, 140) * 1000;
      return { income, commitments: Math.round(income * (0.04 + rand() * 0.14)), price, down: Math.round(price * (0.15 + rand() * 0.1)), term: pick([60, 72]) };
    }
    const bad = rand() < 0.1;   // roughly one in ten honest applicants fails credit policy
    const income = Math.round((bad && rand() < 0.4 ? 1800 + rand() * 600 : 3200 + Math.pow(rand(), 1.5) * 9000) / 10) * 10, price = ri(35, 130) * 1000;
    const ratio = bad ? 0.35 + rand() * 0.3 : 0.04 + rand() * rand() * 0.3;
    return { income, commitments: Math.round(income * ratio), price,
      down: Math.round(price * (bad && rand() < 0.4 ? 0.02 : 0.1 + rand() * 0.25)), term: bad && rand() < 0.4 ? 96 : pick([48, 60, 60, 72, 72, 84]) };
  };

  const apps = [];
  const blank = (who, when, extra = {}) => ({
    who, when, ...profile(false), phone: entity.phone(), device: entity.device(), bank: entity.bank(), address: entity.address(),
    employer: rand() < 0.3 ? employer(true) : employer(), dealer: pickDealer(), isFraud: false, fraud: false, fraudConfirmedAt: null,
    segment: 'background', ring: null, ...extra
  });
  const confirm = (a, lagLo, lagHi, p = 1) => {
    a.isFraud = true;
    if (rand() < p) { const at = a.when + ri(lagLo, lagHi) * DAY; if (at <= DATA_END) { a.fraud = true; a.fraudConfirmedAt = iso(at); } }
  };
  const anyDate = (endPad = 25) => START + rand() * (DATA_END - START - endPad * DAY);

  // 1. Background applicants (a few lone fraudsters with no shared identifiers: a graph cannot see these)
  for (let i = 0; i < background; i++) {
    const a = blank(person(), anyDate());
    if (rand() < 0.006) { Object.assign(a, profile(true)); confirm(a, 30, 90); a.segment = 'lone_fraud'; }
    apps.push(a);
  }
  // 2. Benign look-alikes: households sharing an address (sometimes a phone), repeat customers
  for (let h = 0; h < 140; h++) {
    const address = entity.address(), surname = pick(LAST), size = ri(2, 4), sharedPhone = rand() < 0.25 ? entity.phone() : null;
    const sharedEmployer = rand() < 0.3 ? employer() : null;
    for (let m = 0; m < size; m++) {
      const a = blank(person(surname), anyDate(), { address, segment: 'household' });
      if (sharedPhone && m < 2) a.phone = sharedPhone;
      if (sharedEmployer) a.employer = sharedEmployer;
      apps.push(a);
    }
  }
  for (let r = 0; r < 60; r++) {
    const first = blank(person(), START + rand() * (DATA_END - START - 220 * DAY), { segment: 'repeat' });
    apps.push(first, { ...first, ...profile(false), when: first.when + ri(120, 200) * DAY, segment: 'repeat', isFraud: false, fraud: false, fraudConfirmedAt: null });
  }
  // 3. Traps: relatives of a confirmed lone fraudster (address-only link; must NOT be referred)
  for (let t = 0; t < 6; t++) {
    const address = entity.address(), surname = pick(LAST), when = anyDate(150);
    const bad = blank(person(surname), when, { address, segment: 'lone_fraud' });
    Object.assign(bad, profile(true)); confirm(bad, 30, 60);
    if (!bad.fraud) { bad.fraud = true; bad.fraudConfirmedAt = iso(Math.min(DATA_END, when + 40 * DAY)); }
    const rel = blank(person(surname), when + ri(60, 120) * DAY, { address, segment: 'household_of_fraud' });
    apps.push(bad, rel);
  }
  // 4. Planted rings
  const rings = [];
  const plant = spec => {
    const members = [];
    const ringDealers = [pickDealer(), pickDealer()];
    for (let i = 0; i < spec.size; i++) {
      const when = spec.start + (spec.span * DAY * i) / Math.max(1, spec.size - 1) + rand() * 2 * DAY;
      const a = blank(person(), when, { ...profile(true), dealer: pick(ringDealers), employer: employer(), segment: 'ring', ring: spec.id });
      if (i > 0) {
        if (spec.mode === 'chain') {
          const p = members[i - 1], k = ['bank', 'device', 'phone'][i % 3]; a[k] = p[k];
        } else if (spec.mode === 'mule') {
          a.bank = members[0].bank;
          if (rand() < 0.35) a.device = members[ri(0, i - 1)].device;
        } else {
          const p = members[ri(Math.max(0, i - 6), i - 1)];
          const k = pick(spec.mode === 'fresh' ? ['device', 'device', 'device', 'phone'] : ['device', 'device', 'phone', 'bank']);
          a[k] = p[k];
          if (rand() < 0.25) a.address = p.address;
        }
      }
      confirm(a, 35, 100, spec.confirmP);
      members.push(a);
    }
    if (spec.confirmP > 0 && !members.some(m => m.fraud)) { members[0].fraud = true; members[0].fraudConfirmedAt = iso(members[0].when + 40 * DAY); }
    for (let x = 0; x < (spec.crossLinks ?? 0); x++) { const a = members[ri(0, members.length - 1)], b = members[ri(0, members.length - 1)]; if (a !== b) b.device = a.device; }
    rings.push({ id: spec.id, name: spec.name, typology: spec.typology, members });
    apps.push(...members);
  };
  const at = d => Date.parse(d + 'T00:00:00Z');
  plant({ id: 'RING-A', name: 'Synthetic-identity farm', typology: 'Shared devices and phones rotated across new identities', mode: 'farm', size: 30, start: at('2024-05-06'), span: 190, confirmP: 0.55, crossLinks: 3 });
  plant({ id: 'RING-B', name: 'Bust-out chain', typology: 'Long relay: each applicant hands one identifier to the next', mode: 'chain', size: 16, start: at('2024-09-02'), span: 230, confirmP: 0.5 });
  plant({ id: 'RING-C', name: 'Mule payout account', typology: 'Unrelated-looking applicants all paid out to one account', mode: 'mule', size: 14, start: at('2025-01-13'), span: 120, confirmP: 0.4 });
  plant({ id: 'RING-D', name: 'Emerging ring (no confirmed fraud yet)', typology: 'Dense device sharing; nothing confirmed, so no label to propagate', mode: 'fresh', size: 12, start: at('2025-03-24'), span: 85, confirmP: 0 });

  apps.sort((a, b) => a.when - b.when);
  const out = apps.map((a, i) => {
    a.id = 'APP-' + String(i + 1).padStart(5, '0');
    return {
      id: a.id, name: a.who.first + ' ' + a.who.last, income: a.income, commitments: a.commitments, price: a.price, down: a.down,
      amount: a.price - a.down, term: a.term, submittedAt: iso(a.when), phone: a.phone, device: a.device, bank: a.bank,
      address: a.address, employer: a.employer, dealer: a.dealer, fraud: a.fraud, fraudConfirmedAt: a.fraudConfirmedAt,
      isFraud: a.isFraud, segment: a.segment, ring: a.ring
    };
  });
  const ds = { asOf: DATA_AS_OF, apps: out, dealers, employers: [...employerPool.values()],
    rings: rings.map(r => ({ id: r.id, name: r.name, typology: r.typology, members: r.members.map(m => m.id) })) };
  ds.showcase = findShowcase(ds);
  return ds;
}

// Pick identifiers a live demo can reuse to land 1, 2 or 4 shared-identifier hops from confirmed fraud.
function findShowcase(ds) {
  const strong = ['phone', 'device', 'bank'];
  const byEntity = new Map();
  for (const a of ds.apps) for (const k of strong) { const e = a[k].id; if (!byEntity.has(e)) byEntity.set(e, []); byEntity.get(e).push(a); }
  const byId = new Map(ds.apps.map(a => [a.id, a]));
  const dist = new Map();
  let frontier = ds.apps.filter(a => a.fraud).map(a => a.id);
  frontier.forEach(id => dist.set(id, 0));
  for (let d = 1; d <= 5 && frontier.length; d++) {
    const next = [];
    for (const id of frontier) for (const k of strong) for (const o of byEntity.get(byId.get(id)[k].id) ?? []) {
      if (!dist.has(o.id)) { dist.set(o.id, d); next.push(o.id); }
    }
    frontier = next;
  }
  const ringApp = d => ds.apps.find(a => a.ring && dist.get(a.id) === d && !a.fraud);
  // an identifier of `a` that no confirmed-fraud application uses directly
  const via = a => strong.find(k => !(byEntity.get(a[k].id) ?? []).some(o => o.fraud) && (byEntity.get(a[k].id) ?? []).length >= 1) ?? 'phone';
  const direct = ds.apps.find(a => a.fraud && a.ring === 'RING-A');
  const two = ringApp(1), four = ringApp(3);
  const household = ds.apps.find(a => a.segment === 'household_of_fraud');
  return {
    direct: direct && { field: 'device', value: direct.device.value },
    twoHop: two && { field: via(two), value: two[via(two)].value },
    fourHop: four && { field: via(four), value: four[via(four)].value },
    relative: household && { field: 'address', value: household.address.value }
  };
}
