// Entity resolution: decide which messy identifier strings are the same real-world phone, device, bank account,
// address or employer, BEFORE anything reaches the graph. The graph only works if "Jln Perdana" and "JALAN PERDANA"
// are one node. Every merge is recorded with the variants seen and a confidence, so an analyst can audit it.

export const FIELDS = ['phone', 'device', 'bank', 'address', 'employer'];
const META = {
  phone: { prefix: 'phone:', kind: 'Phone', label: v => 'Phone •••• ' + v.slice(-4) },
  device: { prefix: 'device:', kind: 'Device', label: v => 'Device ' + v },
  bank: { prefix: 'bank:', kind: 'BankAccount', label: v => 'Acct •••• ' + v.slice(-4) },
  address: { prefix: 'addr:', kind: 'Address', label: v => v },
  employer: { prefix: 'emp:', kind: 'Employer', label: v => v }
};
const FUZZY = new Set(['address', 'employer']);
const ABBR = { jln: 'jalan', lrg: 'lorong', psn: 'persiaran' };
const title = s => s.replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase());

export const mkEntity = (field, value) => ({ id: META[field].prefix + value, kind: META[field].kind, label: META[field].label(value), value });

// Deterministic clean form of a raw value. Clean input is returned unchanged.
export function canonValue(field, raw) {
  const v = String(raw ?? '').trim();
  switch (field) {
    case 'phone': { const d = v.replace(/\D/g, ''); return d.startsWith('60') ? '0' + d.slice(2) : d; }
    case 'bank': return v.toUpperCase().replace(/[^A-Z0-9]/g, '');
    case 'device': { const d = v.toUpperCase().replace(/[\s-]/g, ''); return d.startsWith('DV') ? 'DV-' + d.slice(2) : d; }
    case 'address': return title(v.toLowerCase().replace(/\b(jln|lrg|psn)\b\.?/g, (m, a) => ABBR[a]).replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim());
    case 'employer': return title(v.toLowerCase().replace(/[.,]/g, '').replace(/\bsendirian berhad\b/g, 'sdn bhd').replace(/\s+/g, ' ').trim());
    default: return v;
  }
}

// Optimal-string-alignment distance: insertions, deletions, substitutions and adjacent swaps each cost 1.
export function osa(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}
// Two clean forms may be the same thing only if they carry the same numbers (house number, company number) and the
// same number of words, and differ by at most two keystrokes. Numbers are a hard block: "12 Jalan X" is never "13 Jalan X".
const block = f => (f.match(/\d+/g) ?? []).join('|') + '#' + f.split(/\s+/).length;
const similar = (a, b) => { const d = osa(a, b); return d > 0 && d <= 2 && 1 - d / Math.max(a.length, b.length) >= 0.9 ? 1 - d / Math.max(a.length, b.length) : 0; };

export function resolveDataset(ds) {
  const perField = {}, report = { clusters: [], stats: { rawIdentifiers: 0, uniqueIdentifiers: 0, mergedIdentifiers: 0, fuzzyMerges: 0, byField: {} } };
  for (const field of FIELDS) {
    // 1. group raw values by clean form
    const forms = new Map();   // canon -> { count, raws: Map(raw -> count) }
    const rawIds = new Set();
    for (const a of ds.apps) {
      const raw = a[field].value, c = canonValue(field, raw);
      if (!forms.has(c)) forms.set(c, { count: 0, raws: new Map() });
      const f = forms.get(c); f.count++; f.raws.set(raw, (f.raws.get(raw) ?? 0) + 1); rawIds.add(raw);
    }
    // 2. fuzzy-merge near-identical clean forms (addresses and employers only)
    const parent = new Map([...forms.keys()].map(k => [k, k])), link = new Map();
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    if (FUZZY.has(field)) {
      const blocks = new Map();
      for (const k of forms.keys()) { const b = block(k); if (!blocks.has(b)) blocks.set(b, []); blocks.get(b).push(k); }
      for (const ks of blocks.values()) for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
        const s = similar(ks[i], ks[j]); if (!s) continue;
        const ra = find(ks[i]), rb = find(ks[j]); if (ra !== rb) { parent.set(ra, rb); } link.set(ks[i], Math.min(link.get(ks[i]) ?? 1, s)); link.set(ks[j], Math.min(link.get(ks[j]) ?? 1, s));
      }
    }
    // 3. one canonical entity per cluster; the form best supported by the data (count, then common spelling) wins
    const tokenFreq = new Map();
    for (const [k, f] of forms) for (const t of k.split(/[\s,]+/)) tokenFreq.set(t, (tokenFreq.get(t) ?? 0) + f.count);
    const score = k => forms.get(k).count * 1000 + k.split(/[\s,]+/).reduce((s, t) => s + Math.log(1 + tokenFreq.get(t)), 0);
    const groups = new Map();
    for (const k of forms.keys()) { const r = find(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(k); }
    const byCanon = new Map(), byRaw = new Map();
    for (const ks of groups.values()) {
      const rep = [...ks].sort((x, y) => score(y) - score(x) || x.localeCompare(y))[0], entity = mkEntity(field, rep);
      const variants = new Map(); let apps = 0;
      for (const k of ks) { byCanon.set(k, { entity, rep }); for (const [raw, n] of forms.get(k).raws) { variants.set(raw, (variants.get(raw) ?? 0) + n); byRaw.set(raw, entity); apps += n; } }
      if (variants.size > 1) {
        const fuzzy = ks.length > 1, conf = fuzzy ? Math.min(...ks.map(k => link.get(k) ?? 1)) : 0.99;
        report.clusters.push({ id: entity.id, field, kind: entity.kind, canonical: entity.value, method: fuzzy ? 'fuzzy' : 'normalised', confidence: Math.round(conf * 100) / 100, apps,
          variants: [...variants].map(([value, count]) => ({ value, count })).sort((x, y) => y.count - x.count || x.value.localeCompare(y.value)) });
        report.stats.mergedIdentifiers += variants.size - 1; if (fuzzy) report.stats.fuzzyMerges += ks.length - 1;
      }
    }
    report.stats.rawIdentifiers += rawIds.size; report.stats.uniqueIdentifiers += groups.size;
    report.stats.byField[field] = { raw: rawIds.size, unique: groups.size };
    perField[field] = { forms, byCanon, byRaw, blocks: FUZZY.has(field) ? (() => { const m = new Map(); for (const k of forms.keys()) { const b = block(k); if (!m.has(b)) m.set(b, []); m.get(b).push(k); } return m; })() : null };
  }
  report.clusters.sort((a, b) => a.confidence - b.confidence || b.apps - a.apps || a.id.localeCompare(b.id));

  const apps = ds.apps.map(a => {
    const out = { ...a }, raw = {};
    for (const f of FIELDS) { const e = perField[f].byRaw.get(a[f].value); if (e.value !== a[f].value) raw[f] = a[f].value; out[f] = e; }
    if (Object.keys(raw).length) out.raw = raw;
    return out;
  });

  // Look up an identifier typed into a new application against everything already known.
  const resolve = (field, rawValue) => {
    const c = canonValue(field, rawValue), p = perField[field], hit = p.byCanon.get(c);
    if (hit) return { entity: hit.entity, method: rawValue === hit.entity.value ? 'exact' : 'normalised', confidence: rawValue === hit.entity.value ? 1 : 0.99, matched: true };
    if (FUZZY.has(field)) for (const k of p.blocks.get(block(c)) ?? []) { const s = similar(c, k); if (s) return { entity: p.byCanon.get(k).entity, method: 'fuzzy', confidence: Math.round(s * 100) / 100, matched: true }; }
    return { entity: mkEntity(field, c), method: 'new', confidence: 1, matched: false };
  };
  return { ds: { ...ds, apps }, report, resolve };
}
