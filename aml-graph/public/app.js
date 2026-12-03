// AML Graph UI. All dynamic text goes through textContent (h() below), never innerHTML.
const $ = s => document.querySelector(s);
const TYPES = { structuring: 'Structuring', cycle: 'Circular flow', layering: 'Layering chain', mule: 'Mule account',
  sanctions: 'Sanctions exposure', hidden_ownership: 'Hidden ownership', id_ring: 'Shared identifier ring' };
const PHASE1 = new Set(['structuring', 'cycle', 'layering', 'mule']);
const metric = a => a.total != null ? myr(a.total) : a.typology === 'sanctions' ? (a.hops === 0 ? 'Direct match' : 'Shared phone or device')
  : a.typology === 'hidden_ownership' ? `${Math.round(a.effective * 100)}% owned` : `${a.count} customers`;
const STATUS = { open: 'Open', escalated: 'Escalated', sar_filed: 'SAR filed', dismissed: 'Dismissed' };
const myr = n => 'MYR ' + Math.round(n).toLocaleString('en-US');
const when = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
let selected = null, queries = null, busy = false;

function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}
const svg = (tag, attrs = {}, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };

async function api(path, opts) {
  const r = await fetch(path, opts && { method: opts.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3500); }
async function guarded(fn) { if (busy) return; busy = true; document.querySelectorAll('button').forEach(b => b.disabled = true); try { await fn(); } catch (e) { toast(e.message); } finally { busy = false; document.querySelectorAll('button').forEach(b => b.disabled = false); } }

// ---- page ------------------------------------------------------------------------------------
async function refresh() {
  const s = await api('/api/status');
  const pill = $('#engine');
  pill.textContent = s.engine === 'neo4j' ? 'Neo4j AuraDB · ' + s.database : s.error ? 'Graph unavailable' : 'In-memory twin (offline)';
  pill.className = 'pill' + (s.engine === 'neo4j' && !s.error ? '' : ' warn');
  const empty = $('#empty');
  if (s.error || !s.ready) {
    empty.hidden = false; empty.replaceChildren(h('div', { class: 'emptyc' },
      h('h2', {}, s.error ? 'Neo4j is not reachable' : 'The graph is empty'),
      h('p', { class: 'muted' }, s.error ?? 'Load the synthetic bank (customers, accounts, transfers, ownership, shared identifiers and watchlists, with planted risk patterns) into Neo4j.'),
      !s.error && h('button', { class: 'primary', onclick: () => guarded(loadData) }, s.job.state === 'running' ? s.job.message : 'Load demo data')));
    ['#score', '#alerts'].forEach(i => $(i).replaceChildren());
    return;
  }
  empty.hidden = true;
  const r = s.lastRun;
  $('#runinfo').textContent = r ? `Last run: ${r.alerts} alerts in ${r.ms} ms, judged as of ${when(r.asOf).slice(0, 10)}` : s.counts ? `${s.counts.accounts.toLocaleString()} accounts · ${s.counts.transfers.toLocaleString()} transfers · ${s.counts.alerts} alerts stored` : '';
  const [truth, list] = await Promise.all([api('/api/truth'), api('/api/alerts' + ($('#status').value ? '?status=' + $('#status').value : ''))]);
  const typ = $('#typ').value;
  renderScore(truth, s.counts?.alerts ?? 0);
  renderList(list.alerts.filter(a => !typ || (typ === 'p1' ? PHASE1.has(a.typology) : typ === 'p2' ? !PHASE1.has(a.typology) : a.typology === typ)));
  if (selected) openAlert(selected);
}

async function loadData() {
  await api('/api/admin/load', { method: 'POST' });
  for (;;) {
    const s = await api('/api/status');
    $('#empty').querySelector('button')?.replaceChildren(s.job.message);
    if (s.job.state === 'done') break;
    if (s.job.state === 'error') throw new Error(s.job.message);
    await new Promise(r => setTimeout(r, 1200));
  }
  await refresh();
}

function renderScore(t, stored) {
  const tile = (n, l, cls = '') => h('div', { class: 'tile ' + cls }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, l));
  $('#score').replaceChildren(
    tile(stored, 'Alerts in the graph'),
    tile(`${t.found} / ${t.planted}`, 'Planted risk patterns found', stored ? (t.found === t.planted ? 'good' : 'bad') : ''),
    tile(t.decoysFlagged.length, `Look-alike decoys wrongly flagged (of ${t.decoys})`, stored ? (t.decoysFlagged.length ? 'bad' : 'good') : ''),
    tile(t.unexplained.length, 'Alerts on ordinary customers', stored ? (t.unexplained.length ? 'bad' : 'good') : ''));
}

function renderList(alerts) {
  const box = $('#alerts');
  if (!alerts.length) { box.replaceChildren(h('p', { class: 'muted pad' }, 'No alerts. Run detection to ask the graph.')); return; }
  box.replaceChildren(...alerts.map(a => h('div', { class: 'row', role: 'listitem', tabindex: 0, 'data-id': a.id, 'aria-selected': a.id === selected ? 'true' : 'false',
    onclick: () => openAlert(a.id), onkeydown: e => { if (e.key === 'Enter') openAlert(a.id); } },
    h('span', { class: 'sev ' + a.severity }, a.severity + ' ' + a.score),
    h('span', { class: 't' }, TYPES[a.typology]),
    h('span', { class: 'amt' }, metric(a)),
    h('span', { class: 's' }, (a.owners.length ? a.owners.join(', ') : a.key)),
    h('span', { class: 'st' }, STATUS[a.status] ?? a.status))));
}

// ---- detail ----------------------------------------------------------------------------------
async function openAlert(id) {
  selected = id;
  let d;
  try { d = await api('/api/alerts/' + encodeURIComponent(id)); } catch (e) { selected = null; $('#detail').replaceChildren(h('p', { class: 'muted pad' }, e.message)); return; }
  if (!queries) queries = await api('/api/queries');
  const a = d.alert, q = queries.typologies.find(t => t.id === a.typology);
  const reason = h('textarea', { rows: 2, placeholder: 'Reason for the decision (kept with the alert)', 'aria-label': 'Reason' });
  const by = h('input', { placeholder: 'Your ID', value: localStorage.getItem('aml-by') ?? 'A2', 'aria-label': 'Your ID' });
  const decide = (outcome, label) => h('button', { class: outcome === 'file_sar' ? 'primary' : '', onclick: () => guarded(async () => {
    localStorage.setItem('aml-by', by.value);
    await api(`/api/alerts/${encodeURIComponent(id)}/decision`, { method: 'POST', body: { outcome, reason: reason.value, by: by.value } });
    toast('Decision recorded'); await refresh();
  }) }, label);

  $('#detail').replaceChildren(
    h('section', {}, h('div', { class: 'dtitle' }, h('span', { class: 'sev ' + a.severity }, a.severity + ' ' + a.score), h('h2', {}, TYPES[a.typology]), h('span', { class: 'stat' }, (STATUS[a.status] ?? a.status))),
      h('p', {}, a.summary),
      h('div', { class: 'kv' }, h('span', {}, 'Alert ', h('b', {}, a.id)), a.highRisk && h('span', {}, h('b', {}, 'High-risk or PEP owner'), ' (+10)'), h('span', {}, 'Judged as of ', h('b', {}, when(a.asOf))))),
    ...(d.network ? [
      h('section', {}, h('h3', {}, 'Connections'), networkView(d.network.nodes, d.network.edges),
        h('div', { class: 'legend' }, h('span', {}, 'Square: company'), h('span', {}, 'Red: high-risk customer'), h('span', {}, 'Amber: politically exposed'), h('span', {}, 'Dashed red: watchlist entry'), h('span', {}, 'Dashed grey: phone, device or address'))),
      h('section', {}, h('h3', {}, `${d.network.nodes.length} parties`),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Type'), h('th', {}, 'Detail'))),
          h('tbody', {}, d.network.nodes.map(n => h('tr', {}, h('td', {}, n.name), h('td', {}, ({ person: 'Customer', company: 'Company', listed: 'Watchlist', identifier: 'Identifier' })[n.type]), h('td', {}, n.sub || '')))))),
    ] : [
      h('section', {}, h('h3', {}, 'Money trail'), graphView(d.nodes, d.edges),
        h('div', { class: 'legend' }, h('span', {}, 'Red: high-risk owner'), h('span', {}, 'Amber: politically exposed'), h('span', {}, 'Dashed: cash'))),
      h('section', {}, h('h3', {}, `${d.edges.length} transfers`),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'When (UTC)'), h('th', {}, 'From'), h('th', {}, 'To'), h('th', { class: 'r' }, 'Amount'))),
          h('tbody', {}, d.edges.map(e => h('tr', {}, h('td', {}, when(e.at)), h('td', {}, label(d.nodes, e.source)), h('td', {}, label(d.nodes, e.target)), h('td', { class: 'r' }, myr(e.amount))))))),
    ]),
    h('section', {}, h('h3', {}, 'Decisions'),
      d.decisions.length ? d.decisions.map(x => h('div', { class: 'decision' }, h('b', {}, `${({ dismiss: 'Dismissed', escalate: 'Escalated', file_sar: 'SAR filed' })[x.outcome]} by ${x.by}`), x.reason, h('span', {}, ' · ' + x.at.slice(0, 16).replace('T', ' ')))) : h('p', { class: 'muted' }, 'No decision yet.'),
      h('div', { class: 'form' }, reason, h('div', { class: 'btns' }, by, decide('dismiss', 'Dismiss as false positive'), decide('escalate', 'Escalate'), decide('file_sar', 'File SAR')))),
    h('section', {}, h('details', {}, h('summary', {}, 'How the graph found it (Cypher)'), h('p', { class: 'muted' }, q.blurb + '. The query runs inside Neo4j; thresholds are passed as parameters.'),
      h('pre', {}, q.cypher), h('pre', {}, JSON.stringify(queries.params, null, 1)))));
  document.querySelectorAll('.row').forEach(r => r.setAttribute('aria-selected', String(r.dataset.id === id)));
}

const label = (nodes, id) => { const n = nodes.find(x => x.id === id); return n.kind === 'cash' ? 'Cash deposits' : `${n.owner ?? '?'} (${n.id})`; };

function graphView(nodes, edges) {
  const W = 640, H = 380, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 60;
  const order = []; for (const e of edges) for (const i of [e.source, e.target]) if (!order.includes(i)) order.push(i);
  const pos = new Map(order.map((id, i) => { const t = (i / order.length) * 2 * Math.PI - Math.PI / 2; return [id, { x: cx + R * 1.25 * Math.cos(t), y: cy + R * Math.sin(t) }]; }));
  const s = svg('svg', { class: 'g', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Transfers between the accounts in this alert' });
  const defs = svg('defs'), m = svg('marker', { id: 'ah', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
  m.append(svg('path', { d: 'M0 0 8 4 0 8z', fill: 'currentColor', style: 'color:var(--accent)' })); defs.append(m); s.append(defs);
  const pairs = new Map(), pairSize = new Map();
  for (const e of edges) { const k = [e.source, e.target].sort().join('|'); pairSize.set(k, (pairSize.get(k) ?? 0) + 1); }
  for (const e of edges) {
    const a = pos.get(e.source), b = pos.get(e.target), k = [e.source, e.target].sort().join('|'), n = pairs.get(k) ?? 0; pairs.set(k, n + 1);
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, off = 14 + n * 14;
    const x1 = a.x + ux * 22, y1 = a.y + uy * 22, x2 = b.x - ux * 24, y2 = b.y - uy * 24, mx = (x1 + x2) / 2 - uy * off, my = (y1 + y2) / 2 + ux * off;
    s.append(svg('path', { class: 'e', d: `M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}`, 'marker-end': 'url(#ah)' }));
    if (edges.length <= 14 && pairSize.get(k) <= 3) s.append(svg('text', { class: 'amt', x: (x1 + 2 * mx + x2) / 4, y: (y1 + 2 * my + y2) / 4, 'text-anchor': 'middle' }, (e.amount >= 1000 ? (e.amount / 1000).toFixed(1) + 'k' : Math.round(e.amount))));
  }
  for (const nd of nodes) {
    const p = pos.get(nd.id), cls = nd.kind === 'cash' ? 'cash' : nd.risk === 'high' ? 'risk' : nd.pep ? 'pep' : '';
    const g = svg('g', { class: 'n ' + cls, transform: `translate(${p.x} ${p.y})` });
    g.append(svg('circle', { r: 17 }));
    g.append(svg('text', { y: 4, 'text-anchor': 'middle' }, nd.kind === 'cash' ? 'CASH' : nd.id.replace('AC-', '')));
    g.append(svg('text', { y: 32, 'text-anchor': 'middle', class: 'sub' }, nd.kind === 'cash' ? '' : (nd.owner ?? '').slice(0, 18)));
    s.append(g);
  }
  return s;
}

// Ownership, identifier and watchlist links: persons are circles, companies squares, list entries dashed red.
function networkView(nodes, edges) {
  const W = 640, H = 400, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 70;
  const pos = new Map(nodes.map((n, i) => { const t = (i / nodes.length) * 2 * Math.PI - Math.PI / 2; return [n.id, { x: cx + R * 1.3 * Math.cos(t), y: cy + R * Math.sin(t) }]; }));
  const s = svg('svg', { class: 'g', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Relationships between the parties in this alert' });
  const defs = svg('defs'), m = svg('marker', { id: 'ah2', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
  m.append(svg('path', { d: 'M0 0 8 4 0 8z', fill: 'currentColor', style: 'color:var(--accent)' })); defs.append(m); s.append(defs);
  for (const e of edges) {
    const a = pos.get(e.source), b = pos.get(e.target), dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    const x1 = a.x + ux * 24, y1 = a.y + uy * 24, x2 = b.x - ux * 26, y2 = b.y - uy * 26;
    s.append(svg('path', { class: 'e', d: `M${x1} ${y1} L${x2} ${y2}`, 'marker-end': 'url(#ah2)' }));
    s.append(svg('text', { class: 'amt', x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 4, 'text-anchor': 'middle' }, e.label));
  }
  for (const n of nodes) {
    const p = pos.get(n.id), cls = n.type === 'listed' ? 'listed' : n.type === 'identifier' ? 'ident' : n.flag === 'risk' ? 'risk' : n.flag === 'pep' ? 'pep' : '';
    const g = svg('g', { class: 'n ' + cls, transform: `translate(${p.x} ${p.y})` });
    g.append(n.type === 'company' || n.type === 'listed' ? svg('rect', { x: -18, y: -15, width: 36, height: 30, rx: 5 }) : svg('circle', { r: n.type === 'identifier' ? 13 : 17 }));
    g.append(svg('text', { y: 4, 'text-anchor': 'middle' }, ({ person: 'P', company: 'Co', listed: n.sub === 'PEP' ? 'PEP' : 'SAN', identifier: n.sub === 'device' ? 'dev' : n.sub === 'phone' ? 'tel' : 'adr' })[n.type]));
    g.append(svg('text', { y: 33, 'text-anchor': 'middle', class: 'sub' }, n.name.length > 24 ? n.name.slice(0, 23) + '…' : n.name));
    s.append(g);
  }
  return s;
}

// ---- wiring ----------------------------------------------------------------------------------
$('#typ').addEventListener('change', () => guarded(refresh));
$('#run').addEventListener('click', () => guarded(async () => { await api('/api/detect', { method: 'POST', body: { daysBack: +$('#asof').value } }); await refresh(); }));
$('#reset').addEventListener('click', () => guarded(async () => { await api('/api/reset', { method: 'POST' }); selected = null; $('#detail').replaceChildren(h('p', { class: 'muted pad' }, 'Select an alert to see the money trail.')); await refresh(); }));
$('#status').addEventListener('change', () => guarded(refresh));
guarded(refresh);
