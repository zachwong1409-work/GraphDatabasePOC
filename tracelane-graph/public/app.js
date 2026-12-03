const main = document.querySelector('#main');
const S = { status: null, saved: [] };
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const myr = n => 'MYR ' + Math.round(n).toLocaleString('en-MY');
const myrM = n => n >= 1e6 ? 'MYR ' + (n / 1e6).toFixed(1) + 'm' : myr(n);
const day = d => d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
const pct = x => (x * 100).toFixed(0) + '%';
const verdict = d => ({ approve: 'Approve', decline: 'Decline', refer: 'Refer' }[d] ?? d);
const GLYPH = { approve: '✓', decline: '–', refer: '!', fraud: '×' };
const chip = d => `<span class="chip ${esc(d)}"><b aria-hidden="true">${GLYPH[d] ?? ''}</b>${verdict(d)}</span>`;
const initials = n => String(n ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const info = (t, side = '') => `<span class="info ${side}" tabindex="0" role="note" aria-label="${esc(t)}"><svg width="15" height="15" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="6.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7 6.2v3.6M7 4.2v.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span class="tipbox" aria-hidden="true">${esc(t)}</span></span>`;
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } } };

/* analyst decisions: kept in this browser only (demo) */
const DECIDED = { approve: 'Approved', decline: 'Declined', refer: 'Referred' };
const decAll = () => { try { return JSON.parse(store.get('tl-decisions') || '{}'); } catch { return {}; } };
const decOf = id => decAll()[id];
function decSet(id, d) { const a = decAll(); if (d) a[id] = { d, at: Date.now() }; else delete a[id]; store.set('tl-decisions', JSON.stringify(a)); setBadge(); }
const statusChip = id => { const x = decOf(id); return x ? `<span class="chip ${x.d}"><b aria-hidden="true">${GLYPH[x.d]}</b>${DECIDED[x.d]}</span>` : ''; };

async function api(path, opts) {
  const r = await fetch('/api' + path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg) { const t = document.querySelector('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 5000); }
const fail = e => { toast(e.message); main.innerHTML = `<div class="panel empty"><h2 style="justify-content:center">Something went wrong</h2><p class="muted">${esc(e.message)}</p></div>`; };
const skeleton = () => { main.innerHTML = '<div class="skel" aria-hidden="true"><i style="height:40px;width:40%"></i><i style="height:96px"></i><i style="height:340px"></i></div>'; };
const crumb = html => { document.querySelector('#crumb').innerHTML = html; };

/* theme */
document.querySelector('#theme').onclick = () => {
  const root = document.documentElement, dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark'; store.set('tl-theme', root.dataset.theme);
};
/* global search */
document.querySelector('#gsearch').onsubmit = e => { e.preventDefault(); const q = document.querySelector('#gq').value.trim(); location.hash = '#/applications?q=' + encodeURIComponent(q); };

async function refreshStatus() {
  S.status = await api('/status');
  const s = S.status, e = document.querySelector('#engine');
  e.className = 'engine' + (s.engine === 'neo4j' && !s.error ? '' : ' warn');
  e.textContent = s.engine === 'neo4j' ? (s.error ? 'Neo4j offline' : 'Neo4j Aura · live') : 'In-memory engine';
  e.title = s.engine === 'neo4j' ? (s.error ? 'Neo4j not reachable' : `Neo4j AuraDB · ${s.database}`) : 'No Neo4j connected';
  e.insertAdjacentHTML('afterbegin', '<i></i>');
  return s;
}
function setBadge() {
  const el = document.querySelector('#qcount'), n = S.saved.filter(r => !decOf(r.id)).length;
  el.hidden = !n; el.textContent = n;
}
async function loadSaved() { try { S.saved = (await api('/applications?filter=saved&limit=60')).rows; setBadge(); } catch { /* badge is optional */ } }

/* ------------------------------------------------------------------ router */
const NAV = { '': 'Dashboard', applications: 'Applications', check: 'New application', how: 'Rules' };
const routes = [[/^#\/applications$/, applications], [/^#\/app\/([\w-]+)$/, m => investigate(m[1])], [/^#\/check$/, check], [/^#\/how$/, how], [/^#?\/?$/, overview]];
async function route() {
  const h = location.hash || '#/', pathOnly = h.split('?')[0];
  let cur = '';
  document.querySelectorAll('#nav a').forEach(a => {
    const k = a.dataset.k, on = k === '' ? pathOnly === '#/' || pathOnly === '#' : pathOnly.includes('/' + k) || (k === 'applications' && pathOnly.startsWith('#/app/'));
    a.classList.toggle('on', on); on ? (a.setAttribute('aria-current', 'page'), cur = k) : a.removeAttribute('aria-current');
  });
  crumb(`<b>${NAV[cur]}</b>`);
  main.setAttribute('aria-busy', 'true'); skeleton();
  try {
    await refreshStatus();
    if (!S.status.ready && !pathOnly.startsWith('#/how')) return needsLoad();
    if (!S.saved.length) loadSaved();
    for (const [re, fn] of routes) { const m = pathOnly.match(re); if (m) { await fn(m); break; } }
  } catch (e) { fail(e); }
  main.setAttribute('aria-busy', 'false'); window.scrollTo(0, 0);
}
addEventListener('hashchange', route); route();

/* ------------------------------------------------------------------ first run */
function needsLoad() {
  const s = S.status;
  if (s.error) { main.innerHTML = `<div class="panel empty"><h2 style="justify-content:center">Can’t reach Neo4j</h2><p class="muted">${esc(s.error)}</p><p class="muted">Check NEO4J_URI, NEO4J_USERNAME and NEO4J_PASSWORD in .env and that the Aura instance is running, then restart.</p></div>`; return; }
  const running = s.job.state === 'running';
  main.innerHTML = `<div class="panel empty"><h2 style="justify-content:center">${running ? 'Loading the demo portfolio' : 'The graph is empty'}</h2>
    <p class="muted" style="max-width:56ch;margin:6px auto 18px">${running ? esc(s.job.message) : 'This loads about 4,200 synthetic applications and their phones, devices, bank accounts, addresses and employers into Neo4j, then scores them. It takes a few minutes.'}</p>
    ${running ? '<div class="progress"><i></i></div>' : '<button id="go">Load demo data</button>'}
    ${s.job.state === 'error' ? `<p style="color:var(--fraud)">${esc(s.job.message)}</p>` : ''}</div>`;
  document.querySelector('#go')?.addEventListener('click', async () => { await api('/admin/load', { method: 'POST' }); route(); });
  if (running) setTimeout(route, 2000);
}

/* ------------------------------------------------------------------ dashboard */
function queueRow(r) {
  const st = statusChip(r.id);
  return `<a class="qrow" href="#/app/${esc(r.id)}"><span class="ini">${esc(initials(r.name))}</span>
    <span class="nm">${esc(r.name)}<small>${esc(r.id)}${r.ringId ? ' · ' + esc(r.ringId) : ''}</small></span>
    <span class="amt">${myr(r.amount)}</span>
    <span class="sc"><span class="bar" aria-hidden="true"><b class="${r.graphScore >= 85 ? 'hot' : ''}" style="width:${r.graphScore}%"></b></span>${Math.round(r.graphScore)}</span>
    ${st || chip('refer')}</a>`;
}
async function overview() {
  const [o, list] = await Promise.all([api('/overview'), api('/applications?filter=saved&limit=60')]), b = o.backtest;
  S.saved = list.rows; setBadge();
  const pending = list.rows.filter(r => !decOf(r.id)), star = pending[0] ?? list.rows[0];
  const lone = b?.missedLoneFraud ?? 0, early = b ? b.fraudPassedRules - b.caughtByGraph - lone : 0;
  const exposure = o.rings.reduce((s, r) => s + r.exposure, 0), held = pending.reduce((s, r) => s + r.amount, 0);
  const shown = (pending.length ? pending : list.rows).slice(0, 6);
  main.innerHTML = `
    <div class="pagehead"><div><h1>Dashboard</h1><p class="sub">${o.apps.toLocaleString()} applications · ${o.rulesApproved.toLocaleString()} passed credit policy</p></div>
      <a class="btn" href="#/check">+ New application</a></div>
    <div class="kpis4">
      <div class="kpi"><div class="l">Awaiting review ${info('Approved by credit policy but referred by the graph because of links to fraud rings. Each needs a decision.')}</div><div class="v ${pending.length ? 'bad' : ''}">${pending.length}</div><div class="s">of ${list.total} referred</div></div>
      <div class="kpi"><div class="l">Held financing ${info('Total amount on the applications still awaiting a decision.')}</div><div class="v">${myrM(held)}</div><div class="s">pending decision</div></div>
      <div class="kpi"><div class="l">Fraud networks ${info('Rings found from shared phones, devices and bank accounts, without being told where to look.')}</div><div class="v">${o.rings.length}</div><div class="s">${myrM(exposure)} financed</div></div>
      <div class="kpi"><div class="l">Caught on day one ${info('Share of fraudulent applications that passed credit policy but were referred by the graph using only what was known when they arrived.')}</div><div class="v">${b ? pct(b.recall) : '–'}</div><div class="s">${b ? `${b.falseReferrals} false referrals` : ''}</div></div>
    </div>
    <div class="dash">
      <section class="card"><header><h2>Review queue ${info('Highest graph scores first. Select an application to see the evidence and decide.')}</h2><span class="grow"></span><a class="more" href="#/applications">View all</a></header>
        <div class="qlist">${shown.length ? shown.map(queueRow).join('') : '<div class="empty muted">Nothing to review.</div>'}</div></section>
      <section class="card herocard"><header><h2>Relationship map ${info('Approved by credit policy, referred by the graph. The red route leads to confirmed fraud.')}</h2><span class="grow"></span>${star ? `<a class="more" href="#/app/${esc(star.id)}">Open ${esc(star.name)} →</a>` : ''}</header>
        <div class="canvas compact hud" id="hero" role="group" aria-label="Relationship map of a referred application">${star ? '' : '<div class="empty muted">No referred applications.</div>'}</div></section>
    </div>
    <div class="dash2">
      ${b ? `<section class="card"><header><h2>Replay ${info(`Each application is scored using only what was known on the day it arrived. Of ${b.fraudPassedRules} fraudulent applications that passed credit policy, this is what the graph would have done.`)}</h2></header><div class="body">
        <div class="stats3"><div><div class="v">${b.caughtByGraph}</div><div class="l">caught</div></div><div><div class="v">${myrM(b.exposureCaught)}</div><div class="l">exposure caught ${info(b.medianLeadDays ? `Typically ${b.medianLeadDays} days before the lender confirmed the case.` : 'Financed amount on caught applications.')}</div></div><div><div class="v">${b.falseReferrals}</div><div class="l">false referrals ${info(`Among ${b.legitPassedRules.toLocaleString()} genuine applications that passed policy.`)}</div></div></div>
        <div class="split" role="img" aria-label="Caught ${b.caughtByGraph}, first in ring ${early}, lone fraud ${lone}"><div style="background:var(--accent);flex:${b.caughtByGraph}">${b.caughtByGraph}</div><div style="background:var(--split-early);flex:${early}">${early}</div><div style="background:var(--split-lone);color:var(--ink);flex:${lone}">${lone}</div></div>
        <div class="legend"><span><i style="background:var(--accent)"></i>Referred ${info('Referred by the graph on the day it was submitted.')}</span><span><i style="background:var(--split-early)"></i>First in ring ${info('Early ring members, before any link or label existed.')}</span><span><i style="background:var(--split-lone)"></i>Lone ${info('Fraudsters sharing nothing with anyone; no graph can see these.')}</span></div></div></section>` : ''}
      <section class="card"><header><h2>Fraud networks ${info('Groups of applications connected by shared phones, devices or bank accounts. Select one to list its applications.')}</h2></header>
        <div>${o.rings.map(ringRow).join('')}</div></section>
    </div>`;
  if (star) {
    try {
      const [g, d] = await Promise.all([api(`/applications/${star.id}/graph`), api('/applications/' + star.id)]);
      renderGraph(document.querySelector('#hero'), g, { focusId: star.id, path: d.today.fraudPaths[0]?.path, reviewAt: S.status.reviewAt, onPick: n => location.hash = '#/app/' + n.id });
    } catch (e) { document.querySelector('#hero').innerHTML = `<div class="empty muted">Graph unavailable: ${esc(e.message)}</div>`; }
  }
}
function ringRow(r) {
  const t0 = Date.parse(r.first), t1 = Date.parse(r.last), span = Math.max(1, t1 - t0), X = t => 6 + (Math.min(Math.max(t, t0), t1) - t0) / span * 588;
  const fl = r.flaggedAt ? X(Date.parse(r.flaggedAt)) : null, cf = r.firstConfirmedAt ? X(Date.parse(r.firstConfirmedAt)) : null;
  return `<a class="ringrow" href="#/applications?ring=${esc(r.id)}"><div><b>${esc(r.typology ?? r.id)}</b><small>${r.members} applicants · ${r.confirmed} confirmed · ${day(r.first)}</small></div>
    <svg viewBox="0 0 600 20" role="img" aria-label="Timeline of ${esc(r.id)}"><line x1="6" x2="594" y1="10" y2="10" stroke="var(--split-lone)" stroke-width="3" stroke-linecap="round"/>
      ${fl !== null ? `<rect x="${fl}" y="5" width="${594 - fl}" height="10" rx="3" fill="var(--refer-fill)" opacity=".35"/><circle cx="${fl}" cy="10" r="6" fill="var(--refer-fill)"/>` : ''}${cf !== null ? `<circle cx="${cf}" cy="10" r="6" fill="var(--fraud)"/>` : ''}</svg>
    <span class="amt">${myrM(r.exposure)}</span></a>`;
}

/* ------------------------------------------------------------------ applications */
const COLS = [['name', 'Applicant'], ['submittedAt', 'Submitted'], ['amount', 'Amount', 'r'], ['ruleDecision', 'Policy'], ['graphScore', 'Graph score'], ['verdict', 'Graph'], ['ringId', 'Network'], ['status', 'Status']];
const graphVerdict = r => r.ruleDecision === 'decline' ? 'none' : r.graphScore >= S.status.reviewAt ? 'refer' : 'clear';
function appTable(rows, sort, onSort, dense) {
  if (!rows.length) return '<div class="panel empty muted">No applications match.</div>';
  const th = ([k, l, cls]) => sort && onSort
    ? `<th class="${cls ?? ''}" scope="col" aria-sort="${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button class="sort" type="button" data-sort="${k}">${l}</button></th>`
    : `<th class="${cls ?? ''}" scope="col"><span>${l}</span></th>`;
  const gv = r => { const g = graphVerdict(r); return g === 'none' ? '<span class="muted">–</span>' : g === 'refer' ? chip('refer') : '<span class="muted">Clear</span>'; };
  return `<div class="tablewrap"><table class="${dense ? 'dense' : ''}"><thead><tr>${COLS.map(th).join('')}</tr></thead><tbody>${rows.map(r => `
    <tr class="link" tabindex="0" data-id="${esc(r.id)}"><td><b>${esc(r.name)}</b><br><span class="muted">${esc(r.id)}${r.fraud ? ' · <span style="color:var(--fraud)">confirmed fraud</span>' : ''}</span></td>
    <td>${day(r.submittedAt)}</td><td class="r">${myr(r.amount)}</td><td>${chip(r.ruleDecision)}</td>
    <td><span class="bar" aria-hidden="true"><b class="${r.graphScore >= 85 ? 'hot' : ''}" style="width:${r.graphScore}%"></b></span>${Math.round(r.graphScore)}</td>
    <td>${gv(r)}</td><td>${esc(r.ringId ?? '–')}</td>
    <td>${statusChip(r.id) || (graphVerdict(r) === 'refer' && !r.fraud ? '<span class="muted">Pending</span>' : '<span class="muted">–</span>')}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindRows() {
  const trs = [...main.querySelectorAll('tr.link')];
  trs.forEach((tr, i) => {
    const go = () => location.hash = '#/app/' + tr.dataset.id; tr.onclick = go;
    tr.onkeydown = e => { if (e.key === 'Enter') go(); else if (e.key === 'ArrowDown') { e.preventDefault(); trs[i + 1]?.focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); trs[i - 1]?.focus(); } };
  });
}
async function applications() {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const st = applications.st ??= { filter: 'saved', q: '', sort: { key: 'graphScore', dir: -1 }, dense: store.get('tl-dense') === '1' };
  const ring = q.get('ring'); if (ring) st.filter = 'ring';
  if (q.has('q')) { st.q = q.get('q'); if (st.q && st.filter === 'saved') st.filter = 'all'; }
  const filters = [['saved', 'Referred'], ['flagged', 'All flagged'], ['fraud', 'Fraud'], ['all', 'All'], ['live', 'Live']];
  main.innerHTML = `<div class="pagehead"><div><h1>Applications</h1></div><a class="btn" href="#/check">+ New application</a></div>
    <div class="tabs" role="group" aria-label="Filter">${filters.map(([k, l]) => `<button type="button" data-f="${k}" class="${st.filter === k ? 'on' : ''}" aria-pressed="${st.filter === k}">${l}</button>`).join('')}${ring ? `<button type="button" class="on" data-f="ring" aria-pressed="true">Network ${esc(ring)}</button>` : ''}
      <span class="tabinfo">${info('Referred: approved by credit policy, flagged by the graph. Flagged: every graph referral. Fraud: confirmed cases. Live: applications checked from New application. Arrow keys move between rows; headings sort.')}</span></div>
    <div class="toolbar"><input id="q" type="search" placeholder="Filter by name or ID" aria-label="Filter" value="${esc(st.q)}"><span class="grow"></span><button type="button" class="ghost sm" id="dense" aria-pressed="${st.dense}">Compact</button></div><div id="tbl"></div>`;
  let data = null;
  const sorted = () => { const { key, dir } = st.sort; const val = r => key === 'verdict' ? graphVerdict(r) : key === 'status' ? (decOf(r.id)?.d ?? '') : r[key]; return [...data.rows].sort((a, b) => { const x = val(a), y = val(b); return (x == null ? 1 : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0) * dir; }); };
  const paint = () => {
    document.querySelector('#tbl').innerHTML = appTable(sorted(), st.sort, true, st.dense) + `<p class="tbl-note">${data.total.toLocaleString()} matching${data.total > data.rows.length ? ', showing the top ' + data.rows.length : ''}.</p>`;
    bindRows();
    document.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { const k = b.dataset.sort; st.sort = { key: k, dir: st.sort.key === k ? -st.sort.dir : (k === 'name' || k === 'ringId' ? 1 : -1) }; paint(); document.querySelector(`[data-sort="${k}"]`)?.focus(); });
  };
  const load = async () => {
    const p = new URLSearchParams({ filter: st.filter === 'ring' ? 'all' : st.filter, q: st.q, limit: 60 }); if (ring && st.filter === 'ring') p.set('ring', ring);
    data = await api('/applications?' + p); paint();
  };
  main.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { st.filter = b.dataset.f; if (st.filter !== 'ring' && (ring || q.has('q'))) location.hash = '#/applications'; else applications(); });
  document.querySelector('#dense').onclick = e => { st.dense = !st.dense; store.set('tl-dense', st.dense ? '1' : '0'); e.currentTarget.setAttribute('aria-pressed', st.dense); paint(); };
  let t; document.querySelector('#q').oninput = e => { st.q = e.target.value; clearTimeout(t); t = setTimeout(load, 250); };
  await load();
}

/* ------------------------------------------------------------------ decision card (shared) */
const reasons = {
  rules: v => `<ul class="reasons">${v.rules.checks.map(c => `<li><span class="tag ${c.ok ? 'pass' : 'fail'}">${c.ok ? 'Pass' : 'Fail'}</span><span>${esc(c.name)}: ${esc(c.value)} <span class="muted">(${esc(c.limit)})</span></span></li>`).join('')}</ul>`,
  graph: v => `<ul class="reasons">${v.parts.length ? v.parts.map(p => `<li class="ev"><span class="pts ${p.points < 0 ? 'neg' : ''}">${p.points > 0 ? '+' : '−'}${Math.abs(p.points)}</span><span>${esc(p.text)}</span><span class="evbar ${p.points < 0 ? 'neg' : ''}" aria-hidden="true"><i style="width:${Math.min(100, Math.abs(p.points) / 70 * 100)}%"></i></span></li>`).join('') : '<li><span class="muted">No notable relationships.</span></li>'}</ul>`
};
function decisionCard(v) {
  const rev = S.status.reviewAt, flip = v.rules.decision === 'approve' && v.decision.decision === 'refer';
  return `<section class="card dcard"><header><h2>Decision ${info('Credit policy judges the application on its own numbers. The graph then scores its relationships from 0 to 100; at or above the marker it is referred.')}</h2></header><div class="body">
    <div class="duo"><div><span class="k">Policy</span>${chip(v.rules.decision)}</div><span class="arrow" aria-hidden="true">→</span><div><span class="k">With graph</span>${chip(v.decision.decision)}</div></div>
    ${flip ? '<div class="flipnote" role="note"><span aria-hidden="true">!</span>Policy approves, graph refers.</div>' : ''}
    <div class="score"><b>${Math.round(v.score)}</b><span>graph score</span></div>${meterHTML(v.score, rev)}
    <h4>Evidence</h4>${reasons.graph(v)}
    ${v.story ? `<div class="story"><b>Route to fraud:</b> ${esc(v.story)}</div>` : ''}
    <details><summary>Credit policy checks</summary>${reasons.rules(v)}</details></div></section>`;
}

/* ------------------------------------------------------------------ case workspace */
function decideBar(id, rec) {
  const el = document.querySelector('#decide'), cur = decOf(id);
  if (cur) {
    el.innerHTML = `<span class="decided">${statusChip(id)}<small>${new Date(cur.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</small></span><button class="ghost sm" type="button" data-undo>Undo</button>`;
    el.querySelector('[data-undo]').onclick = () => { decSet(id, null); decideBar(id, rec); };
    return;
  }
  el.innerHTML = ['decline', 'refer', 'approve'].map(d => `<button type="button" data-d="${d}" class="${d === rec ? 'rec' : 'ghost'}">${verdict(d)}</button>`).join('') + info('Your decision is saved in this browser only. This is a demo; nothing is sent to a lender.', 'r');
  el.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { decSet(id, b.dataset.d); toast(`${DECIDED[b.dataset.d]} · saved on this device`); decideBar(id, rec); });
}
async function investigate(id, mode = 'today') {
  const d = await api('/applications/' + id), a = d.app, v = mode === 'today' ? d.today : d.atSubmission, rev = S.status.reviewAt;
  const best = v.fraudPaths[0], g0 = graphVerdict({ ruleDecision: d.today.rules.decision, graphScore: d.today.score });
  crumb(`<a href="#/applications">Applications</a> / <b>${esc(a.name)}</b>`);
  main.innerHTML = `<div class="casehead"><span class="ini lg">${esc(initials(a.name))}</span>
      <div class="who"><h1>${esc(a.name)} ${a.fraud ? '<span class="chip fraud"><b>×</b>Confirmed fraud</span>' : ''}</h1>
        <p class="meta">${esc(a.id)} · ${myr(a.amount)} · ${a.term} months · ${day(a.submittedAt)}${a.fraud ? ` · confirmed ${day(a.fraudConfirmedAt)}` : ''}</p></div>
      <div class="decide" id="decide"></div></div>
    <div class="case"><div class="left">
      <section class="card"><header><h2>Relationship map ${info('Diamonds are phones, devices and bank accounts (strong links). Squares with dashed lines are addresses and employers (weak). The red route is the shortest way to confirmed fraud.')}</h2><span class="grow"></span>
        <div class="seg" role="group" aria-label="Point in time"><button type="button" data-m="today" class="${mode === 'today' ? 'on' : ''}" aria-pressed="${mode === 'today'}">Today</button><button type="button" data-m="submission" class="${mode === 'today' ? '' : 'on'}" aria-pressed="${mode !== 'today'}">At submission</button></div>
        ${info(`Today uses everything the graph knows now. At submission uses only what was known on ${day(d.atSubmission.asOf)}.`, 'r')}</header>
        <div class="canvas hud" id="canvas"><div class="muted" style="padding:20px">Loading graph…</div></div></section>
      ${v.shared.length ? `<section class="card"><header><h2>Shared identifiers ${info('Identifiers this application shares with other applications.')}</h2></header><div class="tablewrap flat"><table><thead><tr><th scope="col"><span>Identifier</span></th><th scope="col"><span>Type</span></th><th class="r" scope="col"><span>Others</span></th><th scope="col"><span>Examples</span></th></tr></thead><tbody>${v.shared.map(s => `<tr><td>${esc(s.label)}</td><td>${{ USES_PHONE: 'Phone', USES_DEVICE: 'Device', PAYS_FROM: 'Bank account', LIVES_AT: 'Address', WORKS_AT: 'Employer' }[s.rel]}</td><td class="r">${s.others}</td><td>${s.sample.map(x => `<a href="#/app/${esc(x)}">${esc(x)}</a>`).join(', ')}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="card"><header><h2>Graph vs SQL ${info('The same question, “which confirmed fraud cases are within four linked applications of this one?”, asked of Neo4j and of a relational database.')}</h2><span class="grow"></span><button id="runcmp" class="ghost sm" type="button">Run both</button></header><div class="body" id="cmp"><span class="muted">Not run yet.</span></div></section>
    </div><div class="right">${decisionCard(v)}<aside class="insp hud" id="insp" aria-label="Selected node" aria-live="polite"></aside></div></div>`;
  decideBar(id, d.today.decision.decision);
  main.querySelectorAll('[data-m]').forEach(b => b.onclick = () => investigate(id, b.dataset.m));
  document.querySelector('#runcmp').onclick = async e => { e.target.disabled = true; e.target.textContent = 'Running…'; try { showCompare(await api(`/applications/${id}/compare?asOf=${mode}`)); e.target.remove(); } catch (x) { toast(x.message); e.target.disabled = false; e.target.textContent = 'Run both'; } };
  const g = await api(`/applications/${id}/graph?asOf=${mode}`);
  renderGraph(document.querySelector('#canvas'), g, { focusId: id, path: best?.path, reviewAt: rev, inspector: document.querySelector('#insp'), fetchGraph: nid => api(`/applications/${nid}/graph?asOf=${mode}`) });
}
function showCompare(c) {
  const f = x => x.found.length ? x.found.map(h => h.id + ' (' + h.hops + ')').join(', ') : 'none', mx = Math.max(c.neo4j.lines, c.sql.lines);
  document.querySelector('#cmp').innerHTML = `<div class="row cols2">
    <div class="panel"><h3>${c.neo4j.engine === 'neo4j' ? 'Neo4j AuraDB' : 'Graph engine (in-memory, Neo4j not connected)'}</h3><div class="stat">${c.neo4j.ms.toFixed(0)} ms</div><div class="muted">finds ${esc(f(c.neo4j))}</div>
      <details><summary>Cypher</summary><pre>${esc(c.neo4j.query)}</pre></details></div>
    <div class="panel"><h3>SQL (SQLite, same data)</h3><div class="stat">${c.sql.ms.toFixed(1)} ms</div><div class="muted">finds ${esc(f(c.sql))}</div>
      <details><summary>SQL</summary><pre>${esc(c.sql.query)}</pre></details></div></div>
    <div class="linebars"><div><span>Cypher</span><i style="width:${c.neo4j.lines / mx * 100}%"></i><span>${c.neo4j.lines} lines</span></div>
      <div><span>SQL</span><i class="sql" style="width:${c.sql.lines / mx * 100}%"></i><span>${c.sql.lines} lines</span></div></div>
    <p style="margin:12px 0 0">${c.same ? '<span class="chip approve"><b>✓</b>Same answer</span>' : '<span class="chip fraud"><b>×</b>Different answers</span>'}
 ${info('Not a race: SQLite runs inside this process while Neo4j timing includes the network trip to Aura. What matters is how the question is expressed: the graph returns the route itself, and another identifier type or hop means editing a pattern, not rewriting joins.')}</p>`;
}

/* ------------------------------------------------------------------ new application */
const emptyForm = { name: '', income: 7000, commitments: 400, price: 85000, down: 17000, term: 60, phone: '', device: '', bank: '', address: '', employer: '' };
async function check() {
  const sc = S.status.showcase;
  const presets = [
    ['New applicant', 'No shared identifiers. Should be approved.', { name: 'Nadia Hamid' }],
    sc.direct && ['Shared device', 'Looks fine on paper, but reuses a confirmed fraudster’s device.', { name: 'Aiman Zaki', device: sc.direct.value }],
    sc.twoHop && ['Two steps away', 'Shares a phone with someone who shares a device with a fraudster.', { name: 'Farah Idris', [sc.twoHop.field]: sc.twoHop.value }],
    sc.relative && ['Relative’s address', 'Address link only. Weak evidence, should not be referred.', { name: 'Hana Karim', address: sc.relative.value }],
    ['Fails policy', 'Too much debt for the income. Declined before the graph matters.', { name: 'Jason Teo', income: 3000, commitments: 1900 }]
  ].filter(Boolean);
  const num = ([k, l]) => `<div><label for="${k}">${l}</label><input id="${k}" name="${k}" type="number" min="0"></div>`;
  const txt = ([k, l, ph]) => `<div class="wide"><label for="${k}">${l}</label><input id="${k}" name="${k}" placeholder="${ph}"></div>`;
  main.innerHTML = `<div class="pagehead"><div><h1>New application ${info('Submit an applicant and watch credit policy and the graph reach their verdicts separately. Each check is written into the graph as a live application and can be cleared afterwards.')}</h1></div></div>
    <div class="pills" role="group" aria-label="Scenarios"><span class="muted pilllbl">Try</span>${presets.map((p, i) => `<span class="pill"><button type="button" data-p="${i}">${esc(p[0])}</button>${info(p[1])}</span>`).join('')}</div>
    <div class="check2"><form id="f" class="card form2">
      <h4>Applicant</h4><div class="wide"><label for="name">Name</label><input id="name" name="name"></div>
      ${[['income', 'Income / month'], ['commitments', 'Commitments / month']].map(num).join('')}
      <h4>Vehicle loan</h4>${[['price', 'Vehicle price'], ['down', 'Down payment'], ['term', 'Term (months)']].map(num).join('')}
      <h4>Linked identifiers ${info('Leave blank to create a new, unshared identifier.')}</h4>
      ${[['phone', 'Phone', 'New number'], ['device', 'Device ID', 'New device'], ['bank', 'Bank account', 'New account'], ['address', 'Address', 'New address']].map(txt).join('')}
      <div class="wide actions"><button type="submit">Run check</button><button type="button" class="ghost" id="reset">Clear live</button></div></form>
      <div id="out"><div class="card dashed"><div class="empty muted">Pick a scenario or run the form.</div></div></div></div>`;
  const form = document.querySelector('#f'), fill = v => { for (const [k, val] of Object.entries({ ...emptyForm, ...v })) if (form.elements[k]) form.elements[k].value = val; };
  fill({});
  const run = async () => {
    const out = document.querySelector('#out'); out.innerHTML = '<div class="skel"><i style="height:420px"></i><i style="height:200px"></i></div>';
    try {
      const body = Object.fromEntries(new FormData(form));
      const d = await api('/live', { method: 'POST', body: JSON.stringify(body) }), v = d.today;
      out.innerHTML = `<div class="left"><section class="card"><header><h2>Relationship map</h2><span class="grow"></span><a class="more" href="#/app/${esc(d.app.id)}">Open case →</a></header><div class="canvas hud" id="canvas"></div></section>
        <div class="row cols2">${decisionCard(v)}<aside class="insp hud" id="insp" aria-label="Selected node" aria-live="polite"></aside></div></div>`;
      const g = await api(`/applications/${d.app.id}/graph`);
      renderGraph(document.querySelector('#canvas'), g, { focusId: d.app.id, path: v.fraudPaths[0]?.path, reviewAt: S.status.reviewAt, inspector: document.querySelector('#insp'), fetchGraph: nid => api(`/applications/${nid}/graph`) });
    } catch (e) { out.innerHTML = `<div class="card"><div class="body"><b>Check failed.</b> <span class="muted">${esc(e.message)}</span></div></div>`; }
  };
  form.onsubmit = e => { e.preventDefault(); run(); };
  main.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { fill(presets[+b.dataset.p][2]); run(); });
  document.querySelector('#reset').onclick = async () => { await api('/live/reset', { method: 'POST' }); toast('Live applications cleared'); };
}

/* ------------------------------------------------------------------ rules */
function how() {
  const s = S.status;
  main.innerHTML = `<div class="pagehead"><div><h1>Rules ${info('Policy sees one application at a time. Rings live in the relationships between them.')}</h1></div></div>
  <div class="dash2" style="margin-bottom:14px">
    <section class="card"><header><h2>Credit policy</h2></header><div class="body"><dl class="kv"><dt>Income</dt><dd>at least MYR ${s.policy.minIncome.toLocaleString()}</dd><dt>Debt service</dt><dd>at most ${s.policy.maxDsr * 100}%</dd><dt>Loan to value</dt><dd>at most ${s.policy.maxLtv * 100}%</dd><dt>Term</dt><dd>at most ${s.policy.maxTerm} months</dd></dl></div></section>
    <section class="card"><header><h2>Graph review ${info('Applications that pass policy are scored 0 to 100 on their relationships.')}</h2></header><div class="body"><dl class="kv"><dt>Referred at</dt><dd>${s.reviewAt} or more</dd><dt>Strong links</dt><dd>Phone, device, bank account</dd><dt>Weak links</dt><dd>Address, employer</dd><dt>Context only</dt><dd>Dealership</dd></dl></div></section></div>
  <section class="card" style="margin-bottom:14px"><header><h2>Score signals</h2></header><div class="tablewrap flat"><table><thead><tr><th scope="col"><span>Signal</span></th><th class="r" scope="col"><span>Points</span></th></tr></thead><tbody>
  <tr><td>Shares an identifier directly with confirmed fraud</td><td class="r">70</td></tr>
  <tr><td>Two, three or four links from confirmed fraud ${info('Starting points; distance weakens the evidence.')}</td><td class="r">55 / 40 / 28</td></tr>
  <tr><td>Route crosses an address or employer ${info('Relatives and colleagues are not accomplices.')}</td><td class="r">−20 each</td></tr>
  <tr><td>Several confirmed cases in the same network</td><td class="r">up to 15</td></tr>
  <tr><td>Tight network of 4+ on shared phones, devices or accounts ${info('Works with no confirmed fraud at all.')}</td><td class="r">25 to 60</td></tr>
  <tr><td>Reuses an identifier seen on another application ${info('Repeat customers stay well under the threshold.')}</td><td class="r">up to 12</td></tr></tbody></table></div></section>
  <div class="dash2">
    <section class="card"><header><h2>Guardrails</h2></header><div class="body"><ul class="plain"><li><b>No peeking.</b> Scores use only what was known at the cutoff date.</li><li><b>Hubs ignored.</b> An address or employer shared by more than ${s.hubLimit} applications says nothing about individuals.</li></ul></div></section>
    <section class="card"><header><h2>Limits ${info('Data is generated with planted rings so results can be checked. Thresholds were tuned on it; a real portfolio needs its own tuning, and referrals still go to a human.')}</h2></header><div class="body"><ul class="plain"><li>Lone fraudsters and the first ring members look clean.</li><li>The dashboard counts these rather than hiding them.</li></ul></div></section></div>
  <p class="muted" style="margin-top:16px;font-size:13px">${s.counts ? `${s.counts.applications.toLocaleString()} applications · ${s.counts.entities.toLocaleString()} identifiers · ${s.counts.relationships.toLocaleString()} relationships · ` : ''}${s.engine === 'neo4j' ? 'Neo4j AuraDB' : 'in-memory engine'}</p>`;
}
