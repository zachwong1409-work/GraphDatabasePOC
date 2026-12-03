// Turns the clean synthetic portfolio into what a real lender's data looks like: the same phone typed three ways,
// addresses abbreviated or shouted, company names with and without "Sdn. Bhd.", and the odd typo. Ground truth is kept
// on `truth` so tests can measure how well entity resolution recovers it. Resolution never reads `truth`.
import { FIELDS, mkEntity, canonValue } from './resolve.mjs';

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function addNoise(ds, { seed = 7, rate = 0.16, typoRate = 0.2 } = {}) {
  const rand = mulberry32(seed), pick = a => a[Math.floor(rand() * a.length)];
  const variant = {
    phone: v => pick(['+60 ' + v.slice(1, 3) + '-' + v.slice(3, 6) + ' ' + v.slice(6), v.slice(0, 3) + ' ' + v.slice(3, 6) + ' ' + v.slice(6), '60' + v.slice(1), v.slice(0, 3) + '-' + v.slice(3)]),
    bank: v => pick([v.toLowerCase().replace(/(.{4})/g, '$1 ').trim(), 'MY-' + v.slice(2), v.slice(0, 6) + ' ' + v.slice(6)]),
    device: v => pick([v.toLowerCase(), v.replace('-', '- '), v.toLowerCase().replace('-', ' ')]),
    address: v => pick([v.replace(/\bJalan\b/, 'Jln').replace(/\bLorong\b/, 'Lrg').replace(/\bPersiaran\b/, 'Psn.'), v.toUpperCase(), v.replace(/^(\d+) /, '$1  '), v.toLowerCase()]),
    employer: v => pick([v.toUpperCase(), v.replace(/Sdn Bhd$/, 'Sdn. Bhd.'), v.replace(/Sdn Bhd$/, 'Sendirian Berhad'), v.toLowerCase() + ' '])
  };
  const typo = v => {
    const toks = v.split(' '), idx = toks.map((t, i) => /^[A-Za-z]{5,}$/.test(t) ? i : -1).filter(i => i >= 0);
    if (!idx.length) return v;
    const i = pick(idx), t = toks[i], k = 1 + Math.floor(rand() * (t.length - 2));
    toks[i] = t.slice(0, k) + t[k + 1] + t[k] + t.slice(k + 2);
    return toks.join(' ');
  };
  const seen = new Set();
  const apps = ds.apps.map(a => {
    const out = { ...a };
    for (const f of FIELDS) {
      const e = a[f], first = !seen.has(e.id); seen.add(e.id);
      let v = e.value;
      // a typo only ever lands on a repeat sighting, so at least one clean spelling of every shared name survives
      if ((f === 'address' || f === 'employer') && !first && rand() < typoRate) v = typo(v);
      else if (rand() < rate) v = variant[f](v);
      if (v !== e.value) out[f] = { ...mkEntity(f, v), truth: e.id };
      else out[f] = { ...e, truth: e.id };
    }
    return out;
  });
  return { ...ds, apps };
}
export { canonValue };
