const main = document.querySelector('#main');
const tokenStore = { get: () => { try { return sessionStorage.getItem('tl-token'); } catch { return null; } }, set: v => { try { v ? sessionStorage.setItem('tl-token', v) : sessionStorage.removeItem('tl-token'); } catch { /* storage blocked */ } } };
const S = { auth: { required: false, user: null }, status: null, saved: [], cases: {}, users: [], chain: null, me: (() => { try { return localStorage.getItem('tl-user') || 'aisha'; } catch { return 'aisha'; } })() };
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

/* case decisions live on the server (append-only, hash-chained); the browser only caches their state */
const DECIDED = { approve: 'Approved', decline: 'Declined', refer: 'Referred' };
const isDone = id => S.cases[id]?.status === 'decided';
const statusChip = id => {
  const x = S.cases[id]; if (!x) return '';
  if (x.status === 'pending_approval') return '<span class="chip refer"><b aria-hidden="true">…</b>Awaiting approval</span>';
  return x.status === 'decided' ? `<span class="chip ${x.decision}"><b aria-hidden="true">${GLYPH[x.decision]}</b>${DECIDED[x.decision]}</span>` : '';
};
const roleName = r => r === 'approver' ? 'Approver' : r === 'compliance_officer' ? 'Compliance Officer' : 'Analyst';
const meUser = () => S.users.find(u => u.id === S.me);
const ago = t => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function loadCases() {
  const j = await api('/cases'); S.users = j.users; S.cases = j.cases; S.chain = j.chain;
  const sel = document.querySelector('#me');
  if (S.auth.required) { S.me = S.auth.user.id; sel.hidden = true; sel.parentElement.hidden = true; signoutBtn(); return; }
  if (!S.users.some(u => u.id === S.me)) S.me = S.users[0].id;
  sel.innerHTML = S.users.map(u => `<option value="${esc(u.id)}">${esc(u.name)} · ${roleName(u.role)}</option>`).join(''); sel.value = S.me;
}
document.querySelector('#me').onchange = e => { S.me = e.target.value; store.set('tl-user', S.me); route(); };

async function api(path, opts) {
  const r = await fetch('/api' + path, { ...opts, headers: { 'Content-Type': 'application/json', 'x-user': S.me, ...(tokenStore.get() ? { Authorization: 'Bearer ' + tokenStore.get() } : {}), ...(opts?.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && S.auth.required && !path.startsWith('/login')) { tokenStore.set(null); S.auth.user = null; throw Object.assign(new Error(j.error || 'Sign in to continue'), { signin: true }); }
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

// the one place that words the data source: local (memory), cloud (Aura) or self-hosted Neo4j
const engineLabel = s => s.engine === 'neo4j' ? (s.error ? 'Neo4j offline' : s.mode.short + ' · ' + s.mode.place) : 'In-memory engine · local';
async function refreshStatus() {
  S.status = await api('/status');
  const s = S.status, e = document.querySelector('#engine');
  e.className = 'engine' + (s.engine === 'neo4j' && !s.error ? '' : ' warn');
  e.textContent = engineLabel(s);
  e.title = s.engine === 'neo4j' ? (s.error ? 'Neo4j not reachable' : `${s.mode.short} · ${s.database}`) : (s.mode.requested === 'memory' ? 'Set to the in-memory engine (TRACELANE_GRAPH=memory)' : 'No Neo4j connected');
  e.insertAdjacentHTML('afterbegin', '<i></i>');
  return s;
}
function setBadge() {
  const el = document.querySelector('#qcount'), n = S.saved.filter(r => !isDone(r.id)).length;
  if (!el) return; // not rendered while the menu is being customised
  el.hidden = !n; el.textContent = n;
}
async function loadSaved() { try { S.saved = (await api('/applications?filter=saved&limit=60')).rows; setBadge(); } catch { /* badge is optional */ } }

/* ------------------------------------------------------------------ router */
/* Menu structure. Each app is a group of pages; adding an app is one entry here. Hiding a page is a view preference kept in this browser, not access control. */
const ITEM = {
  home: { label: 'Home', href: '#/', icon: '<path d="M3 9.5 10 3l7 6.5V17H3z"/><path d="M8 17v-5h4v5"/>' },
  start: { label: 'Get started', href: '#/start', icon: '<circle cx="10" cy="10" r="7"/><path d="m8.5 7 4 3-4 3z"/>' },
  loan: { label: 'Overview', crumb: 'Loan approval', href: '#/loan', icon: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="11" y="3" width="6" height="6" rx="1.5"/><rect x="3" y="11" width="6" height="6" rx="1.5"/><rect x="11" y="11" width="6" height="6" rx="1.5"/>' },
  applications: { label: 'Applications', href: '#/applications', icon: '<path d="M6 5h11M6 10h11M6 15h11"/><circle cx="3" cy="5" r=".6"/><circle cx="3" cy="10" r=".6"/><circle cx="3" cy="15" r=".6"/>' },
  check: { label: 'New application', href: '#/check', icon: '<circle cx="10" cy="10" r="7"/><path d="M10 6.5v7M6.5 10h7"/>' },
  dealers: { label: 'Dealers', href: '#/dealers', icon: '<path d="M3 9l1.5-4.5h11L17 9M3 9v7h14V9M3 9h14M8 16v-4h4v4"/>' },
  report: { label: 'Pilot report', href: '#/report', icon: '<path d="M4 16V9M10 16V4M16 16v-5"/>' },
  mule: { label: 'Mule networks', href: '#/mule', icon: '<circle cx="4" cy="10" r="2"/><circle cx="16" cy="5" r="2"/><circle cx="16" cy="15" r="2"/><circle cx="10" cy="10" r="2"/><path d="M6 10h2M12 9l2.5-3M12 11l2.5 3"/>' },
  cases: { label: 'Cases', href: '#/cases', icon: '<circle cx="6" cy="6" r="2.4"/><circle cx="14" cy="6" r="2.4"/><circle cx="10" cy="14.500" r="2.4"/><path d="M8 6h4M7 8l2 4.200M13 8l-2 4.200"/>' },
  due: { label: 'Reports due', href: '#/due', icon: '<circle cx="10" cy="10" r="7"/><path d="M10 6v4.2l2.8 1.6"/>' },
  aml: { label: 'Typology alerts', href: '#/aml', icon: '<path d="M10 3 17.5 16h-15z"/><path d="M10 8.5v3.2M10 13.700v.1"/>' },
  identity: { label: 'Identity matching', href: '#/identity', icon: '<circle cx="6" cy="10" r="3.2"/><circle cx="14" cy="10" r="3.2"/>' },
  audit: { label: 'Audit log', href: '#/audit', icon: '<path d="M5 3.5h10v13H5z"/><path d="M8 8l1.2 1.2L12 6.6M8 13h4"/>' },
  model: { label: 'Model and controls', href: '#/model', icon: '<path d="M5 3.5h10v13H5z"/><path d="M8 7h4M8 10h4M8 13h2"/>' },
  how: { label: 'Rules', href: '#/how', icon: '<path d="M10 2.5 16.5 5v4.6c0 3.7-2.7 6.4-6.5 7.9-3.8-1.5-6.5-4.2-6.5-7.9V5z"/><path d="m7.2 10 2 2 3.6-4"/>' }
};
const APPS = [
  { id: 'loan', name: 'Loan approval', blurb: 'Catch fraud rings in loan applications and decide with the evidence in front of you.', items: ['loan', 'applications', 'check', 'dealers', 'report'] },
  { id: 'aml', name: 'AML investigation', blurb: 'Find mule account networks and typology alerts (structuring, circular flow, sanctions, hidden ownership), and draft suspicious transaction reports.', items: ['mule', 'aml', 'cases', 'due'] },
  { id: 'platform', name: 'Platform', blurb: 'Shared tools: identity matching, the audit log, the model description and the rules.', items: ['identity', 'audit', 'model', 'how'] }
];
const LOCKED = new Set(['applications', 'mule']); // work queues: never hideable, so waiting work cannot be buried
const pref = (k, d) => { try { return JSON.parse(store.get(k)) ?? d; } catch { return d; } };
const appOf = k => APPS.find(a => a.items.includes(k))?.id;
const keyOf = p => p === '#/' || p === '#' || p === '' ? 'home' : p.startsWith('#/app/') || p.startsWith('#/file/') ? 'applications' : (p.match(/^#\/(\w+)/) || [])[1];
const navEl = document.querySelector('#nav');
const navLink = (k, on) => { const it = ITEM[k]; return `<a href="${it.href}" data-k="${k}"${on ? ' class="on" aria-current="page"' : ''}><svg viewBox="0 0 20 20" aria-hidden="true">${it.icon}</svg><span>${esc(it.label)}</span>${k === 'applications' ? '<em id="qcount" class="badge" hidden></em>' : ''}</a>`; };
function renderNav(cur) {
  const hidden = new Set(pref('tl-hidden', [])), coll = new Set(pref('tl-coll', [])), edit = !!S.editNav;
  const item = k => edit ? `<label class="navedit"><input type="checkbox" data-vis="${k}"${hidden.has(k) ? '' : ' checked'}${LOCKED.has(k) ? ' disabled checked' : ''}><span>${esc(ITEM[k].label)}</span>${LOCKED.has(k) ? '<small>always shown</small>' : ''}</label>` : navLink(k, k === cur);
  const groups = APPS.map(a => {
    const ks = edit ? a.items : a.items.filter(k => !hidden.has(k) || k === cur); if (!ks.length) return '';
    const open = edit || !coll.has(a.id);
    return `<div class="navgroup"><button type="button" class="grp" data-grp="${a.id}" aria-expanded="${open}"><span>${esc(a.name)}</span><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>${open ? `<div class="grpitems">${ks.map(item).join('')}</div>` : ''}</div>`;
  }).join('');
  navEl.innerHTML = navLink('home', cur === 'home') + navLink('start', cur === 'start') + groups + `<button type="button" class="navcust" id="navcust" aria-pressed="${edit}">${edit ? 'Done' : 'Customise menu'}</button>` + (edit ? '<p class="navnote">Hiding a page only removes it from this menu in this browser. It does not block access.</p>' : '');
  setBadge();
}
navEl.addEventListener('click', e => {
  const g = e.target.closest('[data-grp]');
  if (g) { const c = new Set(pref('tl-coll', [])); c.has(g.dataset.grp) ? c.delete(g.dataset.grp) : c.add(g.dataset.grp); store.set('tl-coll', JSON.stringify([...c])); renderNav(S.cur); }
  else if (e.target.closest('#navcust')) { S.editNav = !S.editNav; renderNav(S.cur); }
});
navEl.addEventListener('change', e => {
  const v = e.target.dataset.vis; if (!v || LOCKED.has(v)) return;
  const h = new Set(pref('tl-hidden', [])); e.target.checked ? h.delete(v) : h.add(v); store.set('tl-hidden', JSON.stringify([...h]));
});
const routes = [[/^#\/loan$/, overview], [/^#\/start$/, start], [/^#\/applications$/, applications], [/^#\/app\/([\w-]+)$/, m => investigate(m[1])], [/^#\/check$/, check], [/^#\/model$/, model], [/^#\/dealers$/, dealers], [/^#\/mule$/, mule], [/^#\/aml$/, amlAlerts], [/^#\/due$/, reportsDue], [/^#\/cases$/, amlCases], [/^#\/cases\/(.+)$/, m => caseView(decodeURIComponent(m[1]))], [/^#\/aml\/(.+)$/, m => amlCase(decodeURIComponent(m[1]))], [/^#\/mule\/(NET-\d+)$/, m => muleCase(m[1])], [/^#\/identity$/, identity], [/^#\/report$/, report], [/^#\/audit$/, audit], [/^#\/file\/([\w-]+)$/, m => caseFile(m[1])], [/^#\/how$/, how], [/^#?\/?$/, home]];
async function route() {
  const h = location.hash || '#/', pathOnly = h.split('?')[0], cur = keyOf(pathOnly);
  S.cur = cur;
  if (S.editNav || !navEl.querySelector(`[data-k="${cur}"]`) || !navEl.children.length) renderNav(cur);
  else navEl.querySelectorAll('a[data-k]').forEach(a => { const on = a.dataset.k === cur; a.classList.toggle('on', on); on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); });
  if (route.last !== h) { route.last = h; if (appOf(cur)) { const u = pref('tl-use', {}); u[cur] = (u[cur] || 0) + 1; store.set('tl-use', JSON.stringify(u)); } } // what "Frequently used" on Home is built from
  crumb(`<b>${esc(ITEM[cur]?.crumb ?? ITEM[cur]?.label ?? '')}</b>`);
  main.setAttribute('aria-busy', 'true'); skeleton();
  try {
    await authInit();
    if (S.auth.required && !S.auth.user) { crumb('<b>Sign in</b>'); main.setAttribute('aria-busy', 'false'); return loginScreen(); }
    await refreshStatus();
    await loadCases();
    if (!S.status.ready && !pathOnly.startsWith('#/how')) return needsLoad();
    if (!S.saved.length) loadSaved();
    for (const [re, fn] of routes) { const m = pathOnly.match(re); if (m) { await fn(m); break; } }
  } catch (e) { if (e.signin) { crumb('<b>Sign in</b>'); main.setAttribute('aria-busy', 'false'); return loginScreen(e.message); } fail(e); }
  main.setAttribute('aria-busy', 'false'); window.scrollTo(0, 0);
}
addEventListener('hashchange', route); route();

/* ------------------------------------------------------------------ home */
const shortcut = k => `<a class="sc2" href="${ITEM[k].href}"><span class="ic ${appOf(k)}"><svg viewBox="0 0 20 20" aria-hidden="true">${ITEM[k].icon}</svg></span><span>${esc(ITEM[k].label)}</span></a>`;
async function home() {
  // each widget loads independently: one failure shows "unavailable" for that widget only, never a zero
  const get = p => api(p).catch(e => { if (e.signin) throw e; return null; });
  const [o, list, m, al, due, cs] = await Promise.all([get('/overview'), get('/applications?filter=saved&limit=60'), get('/mule'), get('/aml'), get('/reports-due'), get('/aml/cases')]);
  if (list) { S.saved = list.rows; setBadge(); }
  const pending = list ? list.rows.filter(r => !isDone(r.id)) : null, awaiting = Object.values(S.cases).filter(c => c.status === 'pending_approval').length;
  const st = n => m?.states[n.id]?.status ?? 'open', b = o?.backtest, me = meUser();
  const muleOpen = m ? m.nets.filter(n => st(n) === 'open').length : null;
  const amlOpen = al ? al.alerts.filter(a => a.status === 'open').length : null;
  const tile = (label, v, sub, href, tip, hot) => `<div class="kpi"><div class="l">${label} ${info(tip)}</div><div class="v ${hot && v ? 'bad' : ''}">${v ?? '–'}</div><div class="s">${v === null ? 'unavailable right now' : `<a href="${href}">${sub} →</a>`}</div></div>`;
  const use = pref('tl-use', {}), DEF = ['applications', 'mule', 'report', 'check', 'dealers', 'identity'];
  const freq = [...new Set([...Object.keys(use).filter(k => ITEM[k] && appOf(k)).sort((a, c) => use[c] - use[a]), ...DEF])].slice(0, 6);
  const exposure = o ? o.rings.reduce((s, r) => s + r.exposure, 0) : 0, maxEx = o ? Math.max(1, ...o.rings.map(r => r.exposure)) : 1;
  const lone = b?.missedLoneFraud ?? 0, early = b ? b.fraudPassedRules - b.caughtByGraph - lone : 0;
  const nets = m ? [...m.nets].sort((a, c) => c.outboundTotal - a.outboundTotal).slice(0, 5) : [], maxOut = Math.max(1, ...nets.map(n => n.outboundTotal));
  const ctl = [[S.chain?.ok, 'Audit log', S.chain ? (S.chain.ok ? `Verified · ${S.chain.count} records` : `Broken at record ${S.chain.brokenAt}`) : 'Unavailable'],
    [S.auth.required, 'Sign-in', S.auth.required ? 'Password sign-in required' : 'Demo mode · anyone can pick an identity'],
    [S.status.engine === 'neo4j' && !S.status.error, 'Graph engine', engineLabel(S.status) + (S.status.mode.aml === 'neo4j' ? ' · AML pages on Neo4j' : '')],
    [true, 'Data', 'Synthetic only · no real customer data']];
  const banner = store.get('tl-start-hide') === '1' ? '' : `<section class="card banner" id="banner"><div><b>New to TraceLane?</b><p class="muted">A five-step walkthrough takes about two minutes and uses the demo data.</p></div><span class="grow"></span><a class="btn" href="#/start">Get started</a><button type="button" class="ghost sm" id="bannerx" aria-label="Hide this">Hide</button></section>`;
  main.innerHTML = `<div class="pagehead"><div><h1>Home</h1><p class="sub">${me ? esc(me.name) + ' · ' + roleName(me.role) + ' · ' : ''}Synthetic demo data</p></div><a class="btn" href="#/check">+ New application</a></div>${banner}
    <div class="home"><div class="col">
      <section class="card"><header><h2>Work waiting ${info('Everything that needs a person. Nothing here is decided automatically.')}</h2></header><div class="body"><div class="tiles">
        ${tile('Applications to review', pending?.length ?? null, 'Open the queue', '#/applications', 'Approved by credit policy but referred by the graph. Each needs a decision.', true)}
        ${tile('Overrides awaiting approval', list ? awaiting : null, 'See applications', '#/applications', 'Decisions that go against the recommendation and need a second person to approve.', true)}
        ${tile('Mule cases open', muleOpen, 'Open networks', '#/mule', 'Network cases with no decision yet.', true)}
        ${tile('Typology alerts open', amlOpen, 'Open alerts', '#/aml', 'Structuring, circular flow, layering, mule account, sanctions, hidden ownership and shared-identifier alerts with no decision yet.', true)}
        ${tile('Cases', cs ? cs.cases.length : null, cs ? `${cs.cases.reduce((n, c) => n + c.alerts.length, 0)} alerts grouped` : 'Open cases', '#/cases', 'Alerts about the same customer, account, phone or device grouped into one case, so they are reviewed once.', false)}
        ${tile('Reports overdue', due ? due.tiles.overdue : null, 'Open reports due', '#/due', 'Internal reports past their deadline: waiting too long for the Compliance Officer, or suspicion established but not yet submitted.', true)}
        ${tile('Waiting for officer', due ? due.tiles.waitingReview : null, 'Open reports due', '#/due', 'Internal reports raised by an analyst and waiting for the Compliance Officer to decide.', false)}</div></div></section>
      <section class="card herocard"><header><h2>Network map ${info('The most urgent network, drawn from the data. Loan rings: an approved-on-paper applicant and the red route to confirmed fraud. Mule networks: where the money came from, which accounts it passed through, and where it left. Select a node to open the case.')}</h2><span class="grow"></span><div class="seg" role="group" aria-label="Choose a map"><button type="button" data-hm="loan" class="on" aria-pressed="true">Loan rings</button><button type="button" data-hm="mule" aria-pressed="false">Mule networks</button></div></header>
        <div id="homemap" style="min-height:380px;display:flex;flex-direction:column"></div><p class="foot" id="homemapcap" style="margin:0;padding:10px 18px"></p></section>
    </div><div class="col">
      <section class="card"><header><h2>Frequently used ${info('Built from the pages you open most in this browser. Until you have a history it shows a sensible starting set.')}</h2><span class="grow"></span><button type="button" class="ghost sm" id="allbtn" aria-expanded="false" aria-controls="allapps">All apps</button></header>
        <div class="body"><div class="sc2grid">${freq.map(shortcut).join('')}</div>
        <div id="allapps" hidden>${APPS.map(a => `<h4 class="mini">${esc(a.name)}</h4><p class="muted appblurb">${esc(a.blurb)}</p><div class="sc2grid">${a.items.map(shortcut).join('')}</div>`).join('')}</div></div></section>
      <section class="card"><header><h2>Mule networks ${info('Related account alerts grouped into one case each, ordered by money that left the network. Synthetic accounts and transfers.')}</h2><span class="grow"></span><a class="more" href="#/mule">View all</a></header>
        <div>${m ? nets.map(n => `<a class="mrow" href="#/mule/${esc(n.id)}"><b>${esc(n.id)}</b><span class="xbar" role="img" aria-label="${myrM(n.outboundTotal)} left the network"><i style="width:${n.outboundTotal / maxOut * 100}%"></i></span><span class="amt">${myrM(n.outboundTotal)}</span>${mchip(st(n))}</a>`).join('') || '<div class="empty muted">No network cases.</div>' : '<div class="empty muted">Unavailable right now.</div>'}</div></section>
      <section class="card"><header><h2>Control health ${info('The state of the safeguards, read live. Anything not in place is shown as such.')}</h2><span class="grow"></span><a class="more" href="#/model">Model and controls</a></header>
        <div class="body ctl">${ctl.map(([ok, name, text]) => `<div><i class="dot ${ok ? 'ok' : 'warn'}" aria-hidden="true"></i><b>${name}</b><span class="muted">${esc(text)}</span></div>`).join('')}</div></section>
    </div></div>
    <div class="dash2" style="margin-top:14px">
      <section class="card"><header><h2>Replay on the demo data ${info('Each application is scored using only what was known on its day. Of the fraudulent applications that passed credit policy, this is what the graph would have done. The data is synthetic, so this shows the mechanics, not real accuracy.')}</h2><span class="grow"></span><a class="more" href="#/report">Pilot report</a></header><div class="body">${b ? `
        <div class="stats3"><div><div class="v">${pct(b.recall)}</div><div class="l">caught on day one</div></div><div><div class="v">${b.caughtByGraph}<small> of ${b.fraudPassedRules}</small></div><div class="l">fraud referred</div></div><div><div class="v">${b.falseReferrals}</div><div class="l">false referrals</div></div></div>
        <div class="split" role="img" aria-label="Caught ${b.caughtByGraph}, first in ring ${early}, lone fraud ${lone}"><div style="background:var(--accent);flex:${b.caughtByGraph}">${b.caughtByGraph}</div><div style="background:var(--split-early);flex:${early}">${early}</div><div style="background:var(--split-lone);color:var(--ink);flex:${lone}">${lone}</div></div>
        <div class="legend"><span><i style="background:var(--accent)"></i>Referred</span><span><i style="background:var(--split-early)"></i>First in ring</span><span><i style="background:var(--split-lone)"></i>Lone fraud</span></div>
        ${b.byRing?.length ? b.byRing.map(r => `<div class="hbar"><span>${esc(r.name.replace(/ \(.*\)/, ''))}</span><span class="track"><i style="width:${r.caught / r.passedRules * 100}%"></i></span><span class="n">${r.caught}/${r.passedRules}</span></div>`).join('') : ''}` : '<div class="empty muted">Replay unavailable right now.</div>'}</div></section>
      <section class="card"><header><h2>Fraud networks ${info('Groups of applications joined by shared phones, devices or bank accounts. Money financed through each network, with the darker part approved after the graph could have flagged it.')}</h2><span class="grow"></span><a class="more" href="#/loan">Loan overview</a></header>
        <div>${o ? o.rings.map(r => ringRow(r, maxEx)).join('') + `<p class="foot">${myrM(exposure)} financed through ${o.rings.length} networks</p>` : '<div class="empty muted">Unavailable right now.</div>'}</div></section>
    </div>`;
  const star = pending?.[0] ?? list?.rows[0], topNet = nets[0];
  const paintMap = async mode => {
    const box = document.querySelector('#homemap'), cap = document.querySelector('#homemapcap'), turn = paintMap.n = (paintMap.n || 0) + 1;
    document.querySelectorAll('[data-hm]').forEach(b => { const on = b.dataset.hm === mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    box.innerHTML = '<div class="empty muted">Loading the map…</div>'; cap.innerHTML = '';
    try {
      if (mode === 'loan') {
        if (!star) { box.innerHTML = '<div class="empty muted">No referred applications.</div>'; return; }
        const [g, d] = await Promise.all([api(`/applications/${star.id}/graph`), api('/applications/' + star.id)]);
        if (turn !== paintMap.n) return;
        box.innerHTML = '<div class="canvas compact hud" id="hero" role="group" aria-label="Relationship map of a referred application" style="flex:1;min-height:380px"></div>';
        renderGraph(document.querySelector('#hero'), g, { focusId: star.id, path: d.today.fraudPaths[0]?.path, reviewAt: S.status.reviewAt, onPick: n => location.hash = '#/app/' + n.id });
        cap.innerHTML = `Top referred application: <a href="#/app/${esc(star.id)}">${esc(star.name)} →</a>`;
      } else {
        if (!topNet) { box.innerHTML = `<div class="empty muted">${m ? 'No network cases.' : 'Unavailable right now.'}</div>`; return; }
        const c = await api('/mule/' + topNet.id);
        if (turn !== paintMap.n) return;
        box.innerHTML = `<div class="body">${flowSVG(c.net)}</div>`;
        cap.innerHTML = `Largest network by money out: <a href="#/mule/${esc(topNet.id)}">${esc(topNet.id)} →</a> · ${myrM(topNet.outboundTotal)} left to outside accounts`;
      }
    } catch (e) { if (turn === paintMap.n) box.innerHTML = `<div class="empty muted">Map unavailable: ${esc(e.message)}</div>`; }
  };
  document.querySelectorAll('[data-hm]').forEach(b => b.onclick = () => paintMap(b.dataset.hm));
  paintMap('loan');
  document.querySelector('#allbtn').onclick = e => { const el = document.querySelector('#allapps'), open = el.hidden; el.hidden = !open; e.target.setAttribute('aria-expanded', open); e.target.textContent = open ? 'Fewer apps' : 'All apps'; };
  const bx = document.querySelector('#bannerx'); if (bx) bx.onclick = () => { store.set('tl-start-hide', '1'); document.querySelector('#banner').remove(); };
}

/* ------------------------------------------------------------------ get started */
async function start() {
  const get = p => api(p).catch(e => { if (e.signin) throw e; return null; });
  const [l, m] = await Promise.all([get('/applications?filter=saved&limit=1'), get('/mule')]);
  const done = new Set(pref('tl-start', []));
  const steps = [
    ['review', 'Open the review queue', 'These applications passed credit policy, and the graph referred them anyway. Each needs a person to decide.', '#/applications', 'Open the queue'],
    ['route', 'Follow the red route to fraud', 'Open the top case. The red route on the map shows how this applicant connects to a confirmed fraud case, through a shared phone, device or bank account.', l?.rows[0] ? '#/app/' + l.rows[0].id : '#/applications', 'Open a case'],
    ['thr', 'Move the threshold', 'The pilot report replays history. Drag the slider to see fraud caught against genuine applicants wrongly referred.', '#/report', 'Open the pilot report'],
    ['mule', 'Open a mule network', 'The same graph applied to money. See how funds move through linked accounts, and the suspicious transaction report draft.', m?.nets[0] ? '#/mule/' + m.nets[0].id : '#/mule', 'Open a network'],
    ['audit', 'Check the audit log', 'Every decision is recorded in a tamper-evident chain. Each record carries the hash of the one before it.', '#/audit', 'Open the log']
  ];
  const n = steps.filter(s => done.has(s[0])).length;
  main.innerHTML = `<div class="pagehead"><div><h1>Get started</h1><p class="sub">${n} of ${steps.length} steps done · about two minutes</p></div></div>
    <section class="card"><div class="body"><p style="margin:0 0 8px"><b>TraceLane finds groups that look like separate people but are linked.</b> It maps what applicants and accounts share, such as phones, devices and bank accounts, and shows a reviewer the route to a known fraud case or the path money took.</p>
      <p class="muted" style="margin:0">People decide. TraceLane recommends, explains and records. Everything here runs on synthetic data we wrote, so the results show the mechanics, not how accurate it would be on a real portfolio.</p></div></section>
    <ol class="steps">${steps.map(([k, t, d, href, cta], i) => `<li class="card step${done.has(k) ? ' done' : ''}"><span class="num" aria-hidden="true">${done.has(k) ? '✓' : i + 1}</span><div class="grow"><b>${esc(t)}</b><p class="muted">${esc(d)}</p></div><a class="btn ghostbtn" href="${href}" data-step="${k}">${esc(cta)}</a></li>`).join('')}</ol>
    <p class="tbl-note">Steps are ticked when you open them. This progress is kept in this browser only.</p>`;
  main.querySelectorAll('[data-step]').forEach(a => a.addEventListener('click', () => { const d = new Set(pref('tl-start', [])); d.add(a.dataset.step); store.set('tl-start', JSON.stringify([...d])); }));
}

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
  const pending = list.rows.filter(r => !isDone(r.id)), awaiting = Object.values(S.cases).filter(c => c.status === 'pending_approval').length, star = pending[0] ?? list.rows[0];
  const lone = b?.missedLoneFraud ?? 0, early = b ? b.fraudPassedRules - b.caughtByGraph - lone : 0;
  const exposure = o.rings.reduce((s, r) => s + r.exposure, 0), held = pending.reduce((s, r) => s + r.amount, 0);
  const shown = (pending.length ? pending : list.rows).slice(0, 6);
  main.innerHTML = `
    <div class="pagehead"><div><h1>Loan approval</h1><p class="sub">${o.apps.toLocaleString()} applications · ${o.rulesApproved.toLocaleString()} passed credit policy</p></div>
      <a class="btn" href="#/check">+ New application</a></div>
    <div class="kpis4">
      <div class="kpi"><div class="l">Awaiting review ${info('Approved by credit policy but referred by the graph because of links to fraud rings. Each needs a decision.')}</div><div class="v ${pending.length ? 'bad' : ''}">${pending.length}</div><div class="s">of ${list.total} referred${awaiting ? ` · ${awaiting} await approval` : ''}</div></div>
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
        ${b.byRing?.length ? `<h4 class="mini">Caught by network ${info('Fraudulent applications that passed credit policy, and how many the graph referred on submission day.')}</h4>${b.byRing.map(r => `<div class="hbar"><span>${esc(r.name.replace(/ \(.*\)/, ''))}</span><span class="track"><i style="width:${r.caught / r.passedRules * 100}%"></i></span><span class="n">${r.caught}/${r.passedRules}</span></div>`).join('')}` : ''}
        <div class="legend"><span><i style="background:var(--accent)"></i>Referred ${info('Referred by the graph on the day it was submitted.')}</span><span><i style="background:var(--split-early)"></i>First in ring ${info('Early ring members, before any link or label existed.')}</span><span><i style="background:var(--split-lone)"></i>Lone ${info('Fraudsters sharing nothing with anyone; no graph can see these.')}</span></div></div></section>` : ''}
      <section class="card"><header><h2>Fraud networks ${info('Groups of applications connected by shared phones, devices or bank accounts. Select one to list its applications.')}</h2></header>
        <div>${o.rings.map(r => ringRow(r, Math.max(...o.rings.map(x => x.exposure)))).join('')}</div>
        <p class="foot"><i class="sw a"></i>Financed through the network <i class="sw b"></i>Approved after the graph could have flagged it ${info('The darker part is money that could have been held had the graph been watching.', 'r')}</p></section>
    </div>`;
  if (star) {
    try {
      const [g, d] = await Promise.all([api(`/applications/${star.id}/graph`), api('/applications/' + star.id)]);
      renderGraph(document.querySelector('#hero'), g, { focusId: star.id, path: d.today.fraudPaths[0]?.path, reviewAt: S.status.reviewAt, onPick: n => location.hash = '#/app/' + n.id });
    } catch (e) { document.querySelector('#hero').innerHTML = `<div class="empty muted">Graph unavailable: ${esc(e.message)}</div>`; }
  }
}
function ringRow(r, max) {
  const hold = r.afterFlag?.exposure ?? 0;
  return `<a class="ringrow" href="#/applications?ring=${esc(r.id)}"><div><b>${esc(r.typology ?? r.id)}</b><small>${r.members} applicants · ${r.confirmed} confirmed${hold ? ` · ${myrM(hold)} holdable` : ''}</small></div>
    <span class="xbar" role="img" aria-label="Exposure ${myrM(r.exposure)}, of which ${myrM(hold)} came after the first flag"><i style="width:${r.exposure / max * 100}%"><b style="width:${r.exposure ? hold / r.exposure * 100 : 0}%"></b></i></span>
    <span class="amt">${myrM(r.exposure)}</span></a>`;
}
/* what a loan officer should do next, from the evidence on the case */
function nextSteps(v, best) {
  if (v.rules.decision === 'decline') return ['Declined by credit policy. The graph is not needed.'];
  const kinds = new Set((best?.path?.nodes ?? []).map(n => n.kind)), out = [];
  if (v.decision.decision !== 'refer') return ['No graph concerns. Proceed on credit policy.'];
  if (kinds.has('Device')) out.push('Confirm the applicant owns the shared device (ask for a device or ID check).');
  if (kinds.has('Phone')) out.push('Call the applicant on a number you already hold to confirm the shared phone.');
  if (kinds.has('BankAccount')) out.push('Confirm the account holder matches the applicant (statement or micro-deposit).');
  if (!out.length && (kinds.has('Address') || kinds.has('Employer'))) out.push('Weak link only. Check whether the fraud case is a relative or colleague before declining.');
  if (v.parts.some(p => p.key === 'dense_ring')) out.push(`Review the ${v.cluster?.size ?? 'other'} linked applications together before releasing funds.`);
  if (v.parts.some(p => p.key === 'multi_fraud') || best?.hops === 1) out.push('Hold disbursement until the checks above are done.');
  return out.length ? out : ['Review the linked applications below.'];
}
function linkedApps(g, focusId, rev) {
  const byId = new Map(g.nodes.map(n => [n.id, n])), adj = new Map(g.nodes.map(n => [n.id, []]));
  for (const e of g.edges) { adj.get(e.from)?.push(e.to); adj.get(e.to)?.push(e.from); }
  const depth = new Map([[focusId, 0]]), via = new Map(), q = [focusId];
  while (q.length) { const u = q.shift(); for (const w of adj.get(u) ?? []) if (!depth.has(w)) { depth.set(w, depth.get(u) + 1); via.set(w, u); q.push(w); } }
  return g.nodes.filter(n => n.kind === 'LoanApp' && n.id !== focusId && depth.has(n.id)).map(n => {
    const p = byId.get(via.get(n.id)), d = depth.get(n.id) / 2;
    return { n, hops: d, via: d === 1 ? p?.label : 'via ' + (byId.get(via.get(via.get(n.id)))?.label ?? 'a linked applicant'), status: n.fraud ? 'fraud' : n.score >= rev ? 'refer' : 'clear' };
  }).sort((a, b) => (a.status === 'fraud' ? 0 : 1) - (b.status === 'fraud' ? 0 : 1) || a.hops - b.hops || b.n.score - a.n.score);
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
  const sorted = () => { const { key, dir } = st.sort; const val = r => key === 'verdict' ? graphVerdict(r) : key === 'status' ? (S.cases[r.id]?.decision ?? S.cases[r.id]?.status ?? '') : r[key]; return [...data.rows].sort((a, b) => { const x = val(a), y = val(b); return (x == null ? 1 : y == null ? -1 : x < y ? -1 : x > y ? 1 : 0) * dir; }); };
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
const EVT = { decision: e => `${DECIDED[e.decision] ?? e.decision}${e.final ? '' : ' (override proposed)'}`, approval: e => e.decision === 'approved' ? 'Override approved' : 'Override rejected', reopen: () => 'Reopened', resolution_flag: () => 'Match flagged', summary: e => e.snapshot?.kind === 'str_draft' ? 'Report draft generated' : 'Summary drafted', aml_review: e => ({ escalate: 'Internal report raised', dismiss: 'Alert dismissed', establish: 'Suspicion established', no_grounds: 'No reasonable grounds recorded', file: 'Marked as submitted', reopen: 'Reopened' }[e.decision] ?? e.decision), case_review: e => ({ escalate: 'Internal report raised', dismiss: 'Case dismissed', establish: 'Suspicion established', no_grounds: 'No reasonable grounds recorded', file: 'Marked as submitted', reopen: 'Reopened' }[e.decision] ?? e.decision), case_split: e => `Alert split off: ${(e.snapshot?.alertId ?? '').slice(0, 40)}`, mule_review: e => ({ escalate: 'Internal report raised', dismiss: 'Dismissed', establish: 'Suspicion established', no_grounds: 'No reasonable grounds recorded', file: 'Marked as submitted', reopen: 'Reopened' }[e.decision] ?? e.decision) };
function activityHTML(events, hashes) {
  return events.length ? `<ol class="activity">${[...events].reverse().map(e => `<li><b>${esc(EVT[e.type](e))}</b> <span class="muted">${esc(e.by.name)} · ${ago(e.at)}${hashes ? ` · #${e.seq} ${esc(e.hash.slice(0, 10))}` : ''}</span>${e.reason ? `<p>${esc(e.reason)}</p>` : ''}</li>`).join('')}</ol>` : '<p class="muted" style="margin:0">No activity yet.</p>';
}
const chainBadge = ch => ch ? (ch.ok ? `<span class="chain ok" title="Every record's hash matches the one before it">Verified · ${ch.count} records</span>` : `<span class="chain bad">Broken at record ${ch.brokenAt}</span>`) : '';
function ask(o, then) {
  const box = document.querySelector('#ask');
  box.innerHTML = `<div class="card askcard"><div class="body"><p>${esc(o.text)}</p><textarea id="askr" rows="2" maxlength="500" aria-label="Reason" placeholder="${o.required ? 'Reason (required)' : 'Reason (optional)'}"></textarea><div class="actions"><button type="button" id="askok">${esc(o.ok)}</button><button type="button" class="ghost" id="askno">Cancel</button></div><p class="err" id="askerr" role="alert"></p></div></div>`;
  const t = box.querySelector('#askr'); t.focus();
  box.querySelector('#askno').onclick = () => { box.innerHTML = ''; };
  box.querySelector('#askok').onclick = async e => {
    e.target.disabled = true;
    try { const r = await o.run(t.value.trim()); box.innerHTML = ''; then(r); }
    catch (x) { box.querySelector('#askerr').textContent = x.message; e.target.disabled = false; }
  };
}
function paintCase(id, rec, cs) {
  if (cs.state.status === 'open') delete S.cases[id]; else S.cases[id] = cs.state;
  S.chain = cs.chain; setBadge();
  const post = (act, body) => api(`/cases/${id}/${act}`, { method: 'POST', body: JSON.stringify(body) });
  const again = r => { toast('Saved to the audit log'); paintCase(id, rec, r); };
  const el = document.querySelector('#decide'), s = cs.state, me = meUser();
  document.querySelector('#activity').innerHTML = activityHTML(cs.events);
  document.querySelector('#chain').innerHTML = chainBadge(cs.chain);
  const canReopen = me && (me.role === 'approver' || s.by?.id === me.id);
  const reopen = label => `<button class="ghost sm" type="button" data-reopen>${label}</button>`;
  if (s.status === 'decided') {
    el.innerHTML = `<span class="decided">${statusChip(id)}<small>by ${esc(s.by.name)}${s.approvedBy ? `, approved by ${esc(s.approvedBy.name)}` : ''} · ${ago(s.at)}</small></span>${canReopen ? reopen('Reopen') : ''}`;
  } else if (s.status === 'pending_approval') {
    const can = me?.role === 'approver' && me.id !== s.by.id;
    el.innerHTML = `<span class="decided">${statusChip(id)}<small>${esc({ approve: 'Approval', decline: 'Decline', refer: 'Referral' }[s.proposed] ?? s.proposed)} override proposed by ${esc(s.by.name)}</small></span>` +
      (can ? '<button type="button" data-ap="1">Approve override</button><button type="button" class="ghost" data-ap="0">Reject</button>' : `<small class="muted">Needs an approver other than ${esc(s.by.name)}</small>`) + (canReopen ? reopen('Withdraw') : '');
  } else {
    el.innerHTML = (s.rejected ? `<small class="muted rej">Override rejected by ${esc(s.rejected.by.name)}: ${esc(s.rejected.reason)}</small>` : '') +
      ['decline', 'refer', 'approve'].map(d => `<button type="button" data-d="${d}" class="${d === rec ? 'rec' : 'ghost'}">${verdict(d)}</button>`).join('') + info('Recorded on the server with the score and evidence at this moment. Approving against the recommendation needs a second approver.', 'r');
  }
  el.querySelectorAll('[data-d]').forEach(b => b.onclick = () => {
    const d = b.dataset.d, override = d === 'approve' && rec !== 'approve';
    ask({ text: override ? `Approving overrides the recommendation (${verdict(rec)}). A different approver must confirm it.` : `Record ${verdict(d)} for this case.`, required: override, ok: override ? 'Propose override' : verdict(d), run: reason => post('decision', { decision: d, reason }) }, again);
  });
  el.querySelectorAll('[data-ap]').forEach(b => b.onclick = () => {
    const yes = b.dataset.ap === '1';
    ask({ text: yes ? 'Confirm the override. Your name is recorded as the second approver.' : 'Reject the override. The case returns to open.', required: !yes, ok: yes ? 'Approve override' : 'Reject', run: reason => post('approval', { approved: yes, reason }) }, again);
  });
  el.querySelectorAll('[data-reopen]').forEach(b => b.onclick = () => ask({ text: 'Reopen this case. The reason is added to the log.', required: true, ok: 'Reopen', run: reason => post('reopen', { reason }) }, again));
}

async function investigate(id, mode = 'today') {
  const [d, cs] = await Promise.all([api('/applications/' + id), api('/cases/' + id)]), a = d.app, v = mode === 'today' ? d.today : d.atSubmission, rev = S.status.reviewAt;
  const best = v.fraudPaths[0], g0 = graphVerdict({ ruleDecision: d.today.rules.decision, graphScore: d.today.score });
  crumb(`<a href="#/applications">Applications</a> / <b>${esc(a.name)}</b>`);
  main.innerHTML = `<div class="casehead"><span class="ini lg">${esc(initials(a.name))}</span>
      <div class="who"><h1>${esc(a.name)} ${a.fraud ? '<span class="chip fraud"><b>×</b>Confirmed fraud</span>' : ''}</h1>
        <p class="meta">${esc(a.id)} · ${myr(a.amount)} · ${a.term} months · ${day(a.submittedAt)}${a.fraud ? ` · confirmed ${day(a.fraudConfirmedAt)}` : ''}</p></div>
      <a class="btn ghost sm" href="#/file/${esc(a.id)}">Case file</a><div class="decide" id="decide"></div></div><div id="ask"></div>
    <div class="case"><div class="left">
      <section class="card sumcard"><div class="body"><p class="headline">${esc(v.decision.summary)}</p>
        <div class="facts">
          <div><span class="k">Nearest fraud</span><b>${best ? `${esc(best.name)}` : 'None found'}</b><small>${best ? `${best.hops} link${best.hops > 1 ? 's' : ''} away${best.weak ? ' · crosses a weak link' : ''}` : 'no confirmed case nearby'}</small></div>
          <div><span class="k">Network</span><b>${v.cluster?.size ? v.cluster.size + ' applications' : 'Standalone'}</b><small>${v.cluster?.size ? `${v.cluster.confirmedOthers} confirmed fraud` : 'shares nothing dense'}</small></div>
          <div><span class="k">Shared identifiers</span><b>${v.shared.length}</b><small>${v.shared.filter(s => ['USES_PHONE', 'USES_DEVICE', 'PAYS_FROM'].includes(s.rel)).length} strong</small></div>
          <div><span class="k">Credit policy</span><b>${v.rules.checks.filter(c => c.ok).length} of ${v.rules.checks.length} passed</b><small>${esc(verdict(v.rules.decision))}</small></div></div>
        <h4 class="mini">Suggested next steps ${info('Based on the kind of link that connects this application to fraud. Ticks are saved on this device only.')}</h4>
        <ul class="steps">${nextSteps(v, best).map((t, i) => `<li><label><input type="checkbox" data-step="${i}"${store.get(`tl-step-${id}-${i}`) === '1' ? ' checked' : ''}><span>${esc(t)}</span></label></li>`).join('')}</ul></div></section>
      <section class="card"><header><h2>Case summary ${info('A draft case note and applicant letter written only from the evidence on this page. Every figure is checked against it. The letter never mentions fraud. Each draft is recorded in the audit log.')}</h2><span class="grow"></span><button id="gensum" class="ghost sm" type="button">Draft</button></header><div class="body" id="sumbody"><span class="muted">Draft a case note and an applicant letter from this evidence.</span></div></section>
      <section class="card"><header><h2>Relationship map ${info('Diamonds are phones, devices and bank accounts (strong links). Squares with dashed lines are addresses and employers (weak). The red route is the shortest way to confirmed fraud.')}</h2><span class="grow"></span>
        <div class="seg" role="group" aria-label="Point in time"><button type="button" data-m="today" class="${mode === 'today' ? 'on' : ''}" aria-pressed="${mode === 'today'}">Today</button><button type="button" data-m="submission" class="${mode === 'today' ? '' : 'on'}" aria-pressed="${mode !== 'today'}">At submission</button></div>
        ${info(`Today uses everything the graph knows now. At submission uses only what was known on ${day(d.atSubmission.asOf)}.`, 'r')}</header>
        <div class="canvas hud" id="canvas"><div class="muted" style="padding:20px">Loading graph…</div></div></section>
      <section class="card"><header><h2>Connected applications ${info('Everyone reachable through shared identifiers, nearest and most serious first. Select one to open its case.')}</h2></header><div id="linked"><div class="body muted">Loading…</div></div></section>
      ${v.shared.length ? `<section class="card"><header><h2>Shared identifiers ${info('Identifiers this application shares with other applications.')}</h2></header><div class="tablewrap flat"><table><thead><tr><th scope="col"><span>Identifier</span></th><th scope="col"><span>Type</span></th><th class="r" scope="col"><span>Others</span></th><th scope="col"><span>Examples</span></th></tr></thead><tbody>${v.shared.map(s => `<tr><td>${esc(s.label)}</td><td>${{ USES_PHONE: 'Phone', USES_DEVICE: 'Device', PAYS_FROM: 'Bank account', LIVES_AT: 'Address', WORKS_AT: 'Employer' }[s.rel]}</td><td class="r">${s.others}</td><td>${s.sample.map(x => `<a href="#/app/${esc(x)}">${esc(x)}</a>`).join(', ')}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="card"><header><h2>Graph vs SQL ${info('The same question, “which confirmed fraud cases are within four linked applications of this one?”, asked of Neo4j and of a relational database.')}</h2><span class="grow"></span><button id="runcmp" class="ghost sm" type="button">Run both</button></header><div class="body" id="cmp"><span class="muted">Not run yet.</span></div></section>
    </div><div class="right">${decisionCard(v)}<section class="card"><header><h2>Activity ${info('Every decision is stored on the server with the score and evidence at that moment. Records are hash-chained, so any later edit is detected.', 'r')}</h2><span class="grow"></span><span id="chain"></span></header><div class="body" id="activity"></div></section><aside class="insp hud" id="insp" aria-label="Selected node" aria-live="polite"></aside></div></div>`;
  paintCase(id, d.today.decision.decision, cs);
  document.querySelector('#gensum').onclick = async e => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Drafting…';
    try {
      const r = await api(`/cases/${id}/summary`, { method: 'POST', body: '{}' });
      document.querySelector('#sumbody').innerHTML = `<p class="headline2">${esc(r.headline)}</p><p class="muted" style="margin:0 0 10px">Written by: ${esc(r.provider)} · ${r.grounding.ok ? '<span class="chain ok">Every figure traced to the evidence</span>' : `<span class="chain bad">Unsupported: ${esc(r.grounding.unsupported.join(', '))}</span>`}</p>
        <details open><summary>Case note</summary><pre class="draft" id="d1">${esc(r.internalNote)}</pre><button class="ghost sm" type="button" data-copy="d1">Copy</button></details>
        <details><summary>Applicant letter (no fraud details)</summary><pre class="draft" id="d2">${esc(r.applicantLetter)}</pre><button class="ghost sm" type="button" data-copy="d2">Copy</button></details>`;
      document.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent); toast('Copied'); } catch { toast('Select the text and copy it'); } });
      btn.textContent = 'Redraft'; btn.disabled = false;
      paintCase(id, d.today.decision.decision, await api('/cases/' + id));
    } catch (x) { toast(x.message); btn.textContent = 'Draft'; btn.disabled = false; }
  };
  main.querySelectorAll('[data-m]').forEach(b => b.onclick = () => investigate(id, b.dataset.m));
  document.querySelector('#runcmp').onclick = async e => { e.target.disabled = true; e.target.textContent = 'Running…'; try { showCompare(await api(`/applications/${id}/compare?asOf=${mode}`)); e.target.remove(); } catch (x) { toast(x.message); e.target.disabled = false; e.target.textContent = 'Run both'; } };
  main.querySelectorAll('[data-step]').forEach(c => c.onchange = () => store.set(`tl-step-${id}-${c.dataset.step}`, c.checked ? '1' : '0'));
  const g = await api(`/applications/${id}/graph?asOf=${mode}`);
  const rows = linkedApps(g, id, rev), lk = document.querySelector('#linked');
  lk.innerHTML = rows.length ? `<div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Applicant</span></th><th scope="col"><span>Distance</span></th><th scope="col"><span>Connected through</span></th><th scope="col"><span>Status</span></th></tr></thead><tbody>${rows.slice(0, 12).map(r => `<tr class="link" tabindex="0" data-id="${esc(r.n.id)}"><td><b>${esc(r.n.label.split(' · ')[0])}</b><br><span class="muted">${esc(r.n.id)}</span></td><td>${r.hops} link${r.hops > 1 ? 's' : ''}</td><td>${esc(r.via)}</td><td>${r.status === 'fraud' ? '<span class="chip fraud"><b>×</b>Confirmed fraud</span>' : r.status === 'refer' ? chip('refer') : '<span class="muted">Clear</span>'}</td></tr>`).join('')}</tbody></table></div>${rows.length > 12 ? `<p class="tbl-note" style="padding:0 18px 12px">+ ${rows.length - 12} more on the map</p>` : ''}` : '<div class="body muted">Not connected to any other application.</div>';
  bindRows();
  renderGraph(document.querySelector('#canvas'), g, { focusId: id, path: best?.path, reviewAt: rev, inspector: document.querySelector('#insp'), fetchGraph: nid => api(`/applications/${nid}/graph?asOf=${mode}`) });
}
function showCompare(c) {
  const f = x => x.found.length ? x.found.map(h => h.id + ' (' + h.hops + ')').join(', ') : 'none', mx = Math.max(c.neo4j.lines, c.sql.lines);
  document.querySelector('#cmp').innerHTML = `<div class="row cols2">
    <div class="panel"><h3>${c.neo4j.engine === 'neo4j' ? (S.status.mode.short) : 'Graph engine (in-memory, Neo4j not connected)'}</h3><div class="stat">${c.neo4j.ms.toFixed(0)} ms</div><div class="muted">finds ${esc(f(c.neo4j))}</div>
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
    sc.direct && ['Messy formats', 'The same fraudster’s device typed in lowercase with a space. Identity matching still links it.', { name: 'Siti Rahim', device: sc.direct.value.toLowerCase().replace('-', ' ') }],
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
      const mt = (d.resolution ?? []).filter(m => m.matched), mtxt = mt.length ? `<section class="card"><header><h2>Identity matching ${info('Each identifier you typed was compared with every identifier already known, ignoring format and small typos.')}</h2></header><div class="body"><ul class="matches">${mt.map(m => `<li><b>${esc(m.field)}</b> “${esc(m.raw)}” → ${esc(m.label)} <span class="chip ${m.method === 'exact' ? 'approve' : 'refer'}">${m.method === 'exact' ? 'Exact' : m.method === 'normalised' ? 'Format differed' : 'Close match ' + Math.round(m.confidence * 100) + '%'}</span></li>`).join('')}</ul></div></section>` : '';
      out.innerHTML = `<div class="left">${mtxt}<section class="card"><header><h2>Relationship map</h2><span class="grow"></span><a class="more" href="#/app/${esc(d.app.id)}">Open case →</a></header><div class="canvas hud" id="canvas"></div></section>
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

/* ------------------------------------------------------------------ pilot report */
async function report() {
  const sw = await api('/report/sweep'), pts = sw.points, def = sw.threshold;
  const saved = +store.get('tl-thr'); let sel = pts.some(p => p.t === saved) ? saved : def;
  const P = t => pts.find(p => p.t === t), pc = (n, d) => d ? (n && n / d < .01 ? '<1%' : Math.round(n / d * 100) + '%') : '–';
  main.innerHTML = `<div class="pagehead"><div><h1>Pilot report ${info('What the graph would have done on each application’s submission day, using only what was known then, among applications that passed credit policy. Move the threshold to see the trade-off.')}</h1><p class="sub">${sw.apps.toLocaleString()} applications · ${sw.fraudPassed} fraudulent and ${sw.legitPassed.toLocaleString()} genuine passed credit policy</p></div>
      <button type="button" class="ghost noprint" id="print">Save as PDF</button></div>
    <section class="card noprint"><div class="body thr"><label for="thr">Referral threshold <b id="thrv"></b></label>
      <input id="thr" type="range" min="5" max="100" step="5" aria-describedby="thrnote">
      <span class="muted" id="thrnote">${info('Applications scoring at or above this are referred to an analyst. Lower catches more fraud but refers more genuine applicants.')}<button type="button" class="ghost sm" id="thrreset">Reset to ${def}</button></span></div></section>
    <div class="kpis4" id="stats" style="margin-top:14px"></div>
    <section class="card"><header><h2>Trade-off ${info('Each point is one threshold. Select the chart to move the threshold.')}</h2><span class="grow"></span><span class="legend"><span><i class="ln a"></i>Fraud caught</span><span><i class="ln b"></i>Genuine wrongly referred</span></span></header><div class="body" id="chart"></div></section>
    <section class="card" style="margin-top:14px"><header><h2>Summary</h2></header><div class="body" id="sum"></div></section>
    <section class="card" style="margin-top:14px"><header><h2>All thresholds</h2></header><div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Threshold</span></th><th class="r" scope="col"><span>Referred</span></th><th class="r" scope="col"><span>Fraud caught</span></th><th class="r" scope="col"><span>Wrongly referred</span></th><th class="r" scope="col"><span>Exposure caught</span></th></tr></thead><tbody id="rows"></tbody></table></div></section>
    <section class="card" style="margin-top:14px"><header><h2>Method and limits</h2></header><div class="body"><ul class="plain"><li>Each application is scored using only data known on its submission day; later applications and fraud confirmations are excluded.</li><li>Only applications that passed credit policy are counted, since the graph acts on those.</li><li>The data is synthetic with planted rings, and fraud labels come from the generator. Results show how the method behaves, not what a real portfolio would give.</li><li>Fraud with no shared identifiers, and the first members of a ring, cannot be seen by any graph.</li></ul></div></section>`;
  const W = 640, H = 220, L = 40, R = 14, T = 12, B = 28, X = t => L + (t - 5) / 95 * (W - L - R), Y = f => T + (1 - f) * (H - T - B);
  const rec = p => sw.fraudPassed ? p.caught / sw.fraudPassed : 0, fr = p => sw.legitPassed ? p.falseReferrals / sw.legitPassed : 0;
  const line = f => pts.map(p => `${X(p.t).toFixed(1)},${Y(f(p)).toFixed(1)}`).join(' ');
  const slider = document.querySelector('#thr'); slider.value = sel;
  const paint = () => {
    const p = P(sel);
    document.querySelector('#thrv').textContent = sel + (sel === def ? ' (current)' : '');
    document.querySelector('#stats').innerHTML = `
      <div class="kpi"><div class="l">Fraud caught</div><div class="v">${pc(p.caught, sw.fraudPassed)}</div><div class="s">${p.caught} of ${sw.fraudPassed}</div></div>
      <div class="kpi"><div class="l">Wrongly referred</div><div class="v ${p.falseReferrals ? 'bad' : ''}">${p.falseReferrals}</div><div class="s">${pc(p.falseReferrals, sw.legitPassed)} of genuine</div></div>
      <div class="kpi"><div class="l">Exposure caught</div><div class="v">${myrM(p.exposureCaught)}</div><div class="s">of ${myrM(sw.exposureFraud)} to fraud</div></div>
      <div class="kpi"><div class="l">Analyst workload ${info('Applications the graph would have referred for review at this threshold.')}</div><div class="v">${p.referrals}</div><div class="s">${p.referrals ? Math.round(p.caught / p.referrals * 100) + '% are fraud' : 'none referred'}</div></div>`;
    document.querySelector('#chart').innerHTML = `<svg class="trade" viewBox="0 0 ${W} ${H}" role="img" aria-label="Fraud caught and genuine applicants wrongly referred, for thresholds from 5 to 100">
      ${[0, .25, .5, .75, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${Y(f)}" y2="${Y(f)}" class="gl"/><text x="${L - 6}" y="${Y(f) + 4}" text-anchor="end">${f * 100}%</text>`).join('')}
      ${[5, 25, 50, 75, 100].map(t => `<text x="${X(t)}" y="${H - 8}" text-anchor="middle">${t}</text>`).join('')}
      <line x1="${X(def)}" x2="${X(def)}" y1="${T}" y2="${H - B}" class="defl"/><text x="${X(def) + 4}" y="${T + 10}" class="deft">current</text>
      <polyline points="${line(rec)}" class="la"/><polyline points="${line(fr)}" class="lb"/>
      <line x1="${X(sel)}" x2="${X(sel)}" y1="${T}" y2="${H - B}" class="sell"/>
      <circle cx="${X(sel)}" cy="${Y(rec(p))}" r="4.5" class="da"/><circle cx="${X(sel)}" cy="${Y(fr(p))}" r="4.5" class="db"/></svg>`;
    const q = P(def);
    document.querySelector('#sum').innerHTML = `<p style="margin:0 0 8px">At a threshold of <b>${sel}</b>, the graph would have referred <b>${p.referrals}</b> applications on the day they arrived. <b>${p.caught}</b> were fraud (${pc(p.caught, sw.fraudPassed)} of the fraud that passed credit policy) and <b>${p.falseReferrals}</b> were genuine (${pc(p.falseReferrals, sw.legitPassed)} of genuine applicants).</p>
      <p class="muted" style="margin:0">That is ${myrM(p.exposureCaught)} of the ${myrM(sw.exposureFraud)} financed to fraud. ${sel === def ? '' : `The current setting of ${def} gives ${q.caught} caught and ${q.falseReferrals} wrongly referred.`}</p>`;
    document.querySelector('#rows').innerHTML = pts.map(x => `<tr class="${x.t === sel ? 'cur' : ''}"><td>${x.t}${x.t === def ? ' · current' : ''}</td><td class="r">${x.referrals}</td><td class="r">${x.caught} (${pc(x.caught, sw.fraudPassed)})</td><td class="r">${x.falseReferrals} (${pc(x.falseReferrals, sw.legitPassed)})</td><td class="r">${myrM(x.exposureCaught)}</td></tr>`).join('');
    store.set('tl-thr', sel);
  };
  slider.oninput = () => { sel = +slider.value; paint(); };
  document.querySelector('#thrreset').onclick = () => { sel = def; slider.value = def; paint(); };
  document.querySelector('#chart').onclick = e => { const svg = e.currentTarget.querySelector('svg'), r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W; sel = Math.min(100, Math.max(5, Math.round(((x - L) / (W - L - R) * 95 + 5) / 5) * 5)); slider.value = sel; paint(); };
  document.querySelector('#print').onclick = () => window.print();
  paint();
}


/* ------------------------------------------------------------------ audit log */
async function audit() {
  const j = await api('/audit?limit=200');
  main.innerHTML = `<div class="pagehead"><div><h1>Audit log ${info('Every decision, override, approval and reopening, newest first. Each record includes the hash of the one before it; if anyone edits or removes a record, verification fails from that point.')}</h1><p class="sub">${j.total} records ${chainBadge(j.chain)}</p></div></div>
    ${j.events.length ? `<div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>#</span></th><th scope="col"><span>Time</span></th><th scope="col"><span>Case</span></th><th scope="col"><span>Event</span></th><th scope="col"><span>By</span></th><th scope="col"><span>Reason</span></th><th scope="col"><span>Hash</span></th></tr></thead><tbody>${j.events.map(e => `<tr><td>${e.seq}</td><td>${ago(e.at)}</td><td>${e.caseId.startsWith('MULE:') ? `<a href="#/mule/${esc(e.caseId.slice(5))}">${esc(e.caseId.slice(5))}</a>` : e.caseId.startsWith('CASE:') ? `<a href="#/cases/${encodeURIComponent(e.caseId.slice(5))}">${esc(e.caseId.slice(5, 38))}</a>` : e.caseId.startsWith('AML:') ? `<a href="#/aml/${encodeURIComponent(e.caseId.slice(4))}">${esc(e.caseId.slice(4, 34))}</a>` : e.caseId.startsWith('ENT:') ? `<a href="#/identity">${esc(e.caseId.slice(4, 30))}</a>` : `<a href="#/app/${esc(e.caseId)}">${esc(e.caseId)}</a>`}</td><td>${esc(EVT[e.type](e))}</td><td>${esc(e.by.name)}<br><span class="muted">${roleName(e.by.role)}</span></td><td>${esc(e.reason || '–')}</td><td><code>${esc(e.hash.slice(0, 10))}</code></td></tr>`).join('')}</tbody></table></div>` : '<div class="card"><div class="empty muted">No decisions recorded yet. Open a case and decide.</div></div>'}`;
}

/* ------------------------------------------------------------------ case file (printable) */
async function caseFile(id) {
  const c = await api('/cases/' + id), a = c.app, dec = [...c.events].reverse().find(e => e.type === 'decision'), snap = dec?.snapshot ?? null;
  crumb(`<a href="#/applications">Applications</a> / <a href="#/app/${esc(id)}">${esc(a.name)}</a> / <b>Case file</b>`);
  const ev = snap ?? { recommended: c.today.decision.decision, score: c.today.score, summary: c.today.decision.summary, parts: c.today.parts, story: c.today.story, ruleDecision: c.today.rules.decision, checks: c.today.rules.checks, asOf: c.today.asOf, reviewAt: S.status.reviewAt };
  main.innerHTML = `<div class="pagehead"><div><h1>Case file · ${esc(a.name)}</h1><p class="sub">${esc(a.id)} · generated ${ago(c.generatedAt)}</p></div><button type="button" class="ghost noprint" id="print">Save as PDF</button></div>
    <section class="card"><header><h2>Application</h2></header><div class="body"><dl class="kv"><dt>Applicant</dt><dd>${esc(a.name)} (${esc(a.id)})</dd><dt>Financed</dt><dd>${myr(a.amount)} over ${a.term} months</dd><dt>Income</dt><dd>${myr(a.income)} / month, commitments ${myr(a.commitments)}</dd><dt>Submitted</dt><dd>${day(a.submittedAt)}</dd><dt>Network</dt><dd>${esc(a.ringId ?? 'None')}</dd></dl></div></section>
    <section class="card" style="margin-top:14px"><header><h2>${snap ? 'Evidence when the decision was made' : 'Current evidence (no decision recorded)'}</h2></header><div class="body">
      <div class="duo"><div><span class="k">Credit policy</span>${chip(ev.ruleDecision)}</div><span class="arrow" aria-hidden="true">→</span><div><span class="k">Recommendation</span>${chip(ev.recommended)}</div><div style="margin-left:18px"><span class="k">Graph score (refer at ${ev.reviewAt})</span><b>${Math.round(ev.score)}</b></div></div>
      <p style="margin:0 0 8px">${esc(ev.summary ?? '')}</p><h4 class="mini">Graph evidence</h4>${reasons.graph({ parts: ev.parts })}
      ${ev.story ? `<div class="story"><b>Route to fraud:</b> ${esc(ev.story)}</div>` : ''}<h4 class="mini">Credit policy checks</h4>${reasons.rules({ rules: { checks: ev.checks ?? [] } })}</div></section>
    <section class="card" style="margin-top:14px"><header><h2>Decision history</h2><span class="grow"></span>${chainBadge(c.chain)}</header><div class="body">${activityHTML(c.events, true)}</div></section>
    <p class="muted" style="font-size:12.5px;margin-top:14px">Synthetic data. Scores use only what was known as of ${day(ev.asOf)}. The decision history is read from an append-only, hash-chained log.</p>`;
  document.querySelector('#print').onclick = () => window.print();
}


/* ------------------------------------------------------------------ identity matching */
async function identity() {
  const j = await api('/identity'), st = j.stats, fl = j.flagged;
  const st8 = identity.st ??= { field: 'all', fuzzy: false };
  const FN = { phone: 'Phone', device: 'Device', bank: 'Bank account', address: 'Address', employer: 'Employer' };
  main.innerHTML = `<div class="pagehead"><div><h1>Identity matching ${info('Before anything is scored, TraceLane decides which differently written identifiers are the same phone, device, account, address or employer. Each merge below lists the spellings seen and a confidence. Without this step, ring members who type a number differently look unrelated.')}</h1><p class="sub">${j.messy ? 'Demo data is deliberately written messily' : 'Clean data'}</p></div></div>
    <div class="kpis4"><div class="kpi"><div class="l">Identifiers received</div><div class="v">${st.rawIdentifiers.toLocaleString()}</div><div class="s">as written</div></div>
      <div class="kpi"><div class="l">Unique after matching</div><div class="v">${st.uniqueIdentifiers.toLocaleString()}</div><div class="s">real-world identifiers</div></div>
      <div class="kpi"><div class="l">Merged ${info('Spellings folded into an identifier we already had.')}</div><div class="v">${st.mergedIdentifiers.toLocaleString()}</div><div class="s">${j.total} identifiers affected</div></div>
      <div class="kpi"><div class="l">Close matches ${info('Joined because they differ by a typo or two, not just formatting. House numbers and company numbers must match exactly, so these are the ones worth reviewing.')}</div><div class="v">${st.fuzzyMerges}</div><div class="s">review recommended</div></div></div>
    <div id="ask"></div>
    <div class="tabs" role="group" aria-label="Identifier type">${['all', 'phone', 'device', 'bank', 'address', 'employer'].map(f => `<button type="button" data-f="${f}" class="${st8.field === f ? 'on' : ''}" aria-pressed="${st8.field === f}">${f === 'all' ? 'All' : FN[f]}</button>`).join('')}<span class="tabinfo"><label class="tog2"><input type="checkbox" id="fz"${st8.fuzzy ? ' checked' : ''}> Close matches only</label></span></div>
    <div id="idtbl"></div>`;
  const paint = () => {
    const rows = j.clusters.filter(c => (st8.field === 'all' || c.field === st8.field) && (!st8.fuzzy || c.method === 'fuzzy'));
    document.querySelector('#idtbl').innerHTML = rows.length ? `<div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>Type</span></th><th scope="col"><span>Matched to</span></th><th scope="col"><span>Written as</span></th><th scope="col"><span>Match</span></th><th class="r" scope="col"><span>Apps</span></th><th scope="col"><span>Review</span></th></tr></thead><tbody>${rows.slice(0, 100).map(c => `<tr><td>${FN[c.field]}</td><td><b>${esc(c.canonical)}</b></td><td class="variants">${c.variants.slice(0, 4).map(v => `<span>${esc(v.value)}${v.count > 1 ? ` ×${v.count}` : ''}</span>`).join('')}${c.variants.length > 4 ? `<span class="muted">+${c.variants.length - 4} more</span>` : ''}</td>
      <td><span class="chip ${c.method === 'fuzzy' ? 'refer' : 'approve'}">${c.method === 'fuzzy' ? 'Close' : 'Format'}</span> <span class="muted">${Math.round(c.confidence * 100)}%</span></td><td class="r">${c.apps}</td>
      <td>${fl[c.id] ? `<span class="chip fraud" title="${esc(fl[c.id].reason)}"><b>!</b>Flagged · ${esc(fl[c.id].by)}</span>` : `<button class="ghost sm" type="button" data-flag="${esc(c.id)}">Flag as wrong</button>`}</td></tr>`).join('')}</tbody></table></div><p class="tbl-note">${rows.length} shown${j.total > j.clusters.length ? ` of ${j.total}` : ''}, least confident first.</p>` : '<div class="card"><div class="empty muted">No matches in this view.</div></div>';
    document.querySelectorAll('[data-flag]').forEach(b => b.onclick = () => ask({ text: 'Say why this match looks wrong. It is recorded in the audit log and applied when the data is next resolved.', required: true, ok: 'Flag match', run: reason => api('/identity/flag', { method: 'POST', body: JSON.stringify({ clusterId: b.dataset.flag, reason }) }) }, r => { Object.assign(fl, r.flagged); toast('Saved to the audit log'); paint(); }));
  };
  main.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { st8.field = b.dataset.f; main.querySelectorAll('[data-f]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); paint(); });
  document.querySelector('#fz').onchange = e => { st8.fuzzy = e.target.checked; paint(); };
  paint();
}


/* ------------------------------------------------------------------ mule and AML networks */
const SIG = { fan_in: 'Many senders', fan_out: 'Many recipients', pass_through: 'Pass-through', fast_dwell: 'Fast turnover', new_account: 'New account', structuring: 'Just under limit', shared_identity: 'Shared device or phone' };
const MSTATE = { open: ['refer', 'Open'], escalated: ['fraud', 'Escalated'], dismissed: ['decline', 'Dismissed'], suspicion: ['fraud', 'Suspicion established'], no_grounds: ['decline', 'No grounds'], filed: ['approve', 'Submitted'] };
const mchip = s => `<span class="chip ${MSTATE[s][0]}">${MSTATE[s][1]}</span>`;
const sigchips = keys => keys.filter(k => SIG[k]).map(k => `<span class="sig">${SIG[k]}</span>`).join('');

async function mule() {
  const j = await api('/mule'), st = j.stats, P = j.params;
  crumb('<b>Mule networks</b>');
  main.innerHTML = `<div class="pagehead"><div><h1>Mule networks ${info('Accounts used to receive and move money for others. TraceLane scores each account on how money moves through it, then joins accounts that pass money to each other or share a device or phone into one network case, so an investigator reviews one case instead of many separate alerts.')}</h1><p class="sub">Synthetic accounts and transfers · last ${st.days} days · ${chainBadge(j.chain)}</p></div></div>
    <div class="kpis4"><div class="kpi"><div class="l">Accounts monitored</div><div class="v">${st.accounts.toLocaleString()}</div><div class="s">${st.transfers.toLocaleString()} transfers</div></div>
      <div class="kpi"><div class="l">Accounts alerted ${info('Score of ' + P.alertAt + ' or more. Each point comes from a stated signal on the case page.')}</div><div class="v">${st.flaggedAccounts}</div><div class="s">scored ${P.alertAt}+</div></div>
      <div class="kpi"><div class="l">Network cases ${info('Related alerts grouped into one case.')}</div><div class="v">${st.networks}</div><div class="s">instead of ${st.flaggedAccounts} separate alerts</div></div>
      <div class="kpi"><div class="l">Money that left networks</div><div class="v">${myrM(st.valueInNetworks)}</div><div class="s">to outside accounts</div></div></div>
    <section class="card" style="margin-bottom:14px"><header><h2>How it did on the demo data ${info('The demo data was written by us with three planted mule patterns and three look-alike decoys (a payroll account, a busy merchant, a family receiving remittances). This shows the rules work as designed. It does not show how they would perform on a real bank’s accounts, where the thresholds must be tuned.')}</h2></header>
      <div class="body"><p style="margin:0">Planted mule accounts alerted: <b>${st.plantedCaught} of ${st.plantedMules}</b> · Look-alike decoys alerted: <b>${st.decoysFlagged} of ${st.decoys}</b> · Other accounts alerted: <b>${st.otherFlagged}</b>. Synthetic data, so treat this as a check of the mechanics, not a measure of real accuracy.</p></div></section>
    <div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>Network</span></th><th class="r" scope="col"><span>Accounts</span></th><th class="r" scope="col"><span>Money in</span></th><th class="r" scope="col"><span>Money out</span></th><th scope="col"><span>Signals</span></th><th scope="col"><span>Dates</span></th><th scope="col"><span>Status</span></th></tr></thead><tbody>${j.nets.map(n => `<tr class="click" data-go="${n.id}"><td><a href="#/mule/${n.id}"><b>${n.id}</b></a></td><td class="r">${n.size}</td><td class="r">${myr(n.inboundTotal)}<br><span class="muted">${n.inboundSources} source${n.inboundSources === 1 ? '' : 's'}</span></td><td class="r">${myr(n.outboundTotal)}<br><span class="muted">${n.outboundDestinations} destination${n.outboundDestinations === 1 ? '' : 's'}</span></td><td class="sigs">${sigchips(n.signals)}</td><td>${esc(n.firstAt)}<br><span class="muted">to ${esc(n.lastAt)}</span></td><td>${mchip((j.states[n.id] ?? { status: 'open' }).status)}</td></tr>`).join('')}</tbody></table></div>
    <p class="tbl-note">Thresholds: ${P.fanMin}+ counterparties in ${P.windowDays} days, ${Math.round(P.passRatio * 100)}% of inflow leaving within ${P.passWithinHours} hours, review limit ${myr(P.structuringLimit)} (a synthetic setting).</p>`;
  main.querySelectorAll('[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = '#/mule/' + r.dataset.go; });
}

// Layered money-flow diagram: outside senders, then accounts by how far they sit from the start, then outside destinations.
function flowSVG(n) {
  const ids = n.accounts.map(a => a.id), hasIn = new Set(n.edges.map(e => e.to)), hasOut = new Set(n.edges.map(e => e.from));
  const depth = new Map(ids.map(i => [i, 0]));
  for (let k = 0; k < ids.length; k++) for (const e of n.edges) if (depth.get(e.to) < depth.get(e.from) + 1 && depth.get(e.from) + 1 < ids.length) depth.set(e.to, depth.get(e.from) + 1);
  const maxD = Math.max(...depth.values()), cols = maxD + 3, W = 760, cw = W / cols, nw = Math.min(124, cw - 34), nh = 36;
  const col = Array.from({ length: cols }, () => []);
  for (const a of n.accounts) col[depth.get(a.id) + 1].push({ id: a.id, label: a.id, sub: 'score ' + a.score, alert: a.alert });
  if (n.inboundSources) col[0].push({ id: 'IN', label: n.inboundSources + ' outside source' + (n.inboundSources === 1 ? '' : 's'), sub: myr(n.inboundTotal), ghost: true });
  if (n.outboundDestinations) col[cols - 1].push({ id: 'OUT', label: n.outboundDestinations + ' outside destination' + (n.outboundDestinations === 1 ? '' : 's'), sub: myr(n.outboundTotal), ghost: true });
  const H = Math.max(...col.map(c => c.length)) * (nh + 14) + 24, pos = new Map();
  col.forEach((cn, ci) => cn.forEach((nd, ri) => pos.set(nd.id, { x: ci * cw + (cw - nw) / 2, y: (H - cn.length * (nh + 14) + 14) / 2 + ri * (nh + 14) })));
  const lines = [], mx = Math.max(1, ...n.edges.map(e => e.amount), n.inboundTotal / Math.max(1, n.accounts.length), n.outboundTotal / Math.max(1, n.accounts.length));
  const line = (f, t, amt, label) => { const p = pos.get(f), q = pos.get(t); if (!p || !q) return; const x1 = p.x + nw, y1 = p.y + nh / 2, x2 = q.x, y2 = q.y + nh / 2, mxp = (x1 + x2) / 2;
    lines.push(`<path d="M${x1} ${y1} C${mxp} ${y1} ${mxp} ${y2} ${x2} ${y2}" fill="none" stroke="var(--accent)" stroke-opacity=".55" stroke-width="${(1 + 3 * Math.sqrt(amt / mx)).toFixed(1)}"><title>${esc(label)}</title></path>`); };
  for (const e of n.edges) line(e.from, e.to, e.amount, `${e.from} to ${e.to}: ${myr(e.amount)} in ${e.count} transfer${e.count === 1 ? '' : 's'}`);
  for (const a of n.accounts) { if (!hasIn.has(a.id)) line('IN', a.id, a.inTotal, `Into ${a.id}: ${myr(a.inTotal)}`); if (!hasOut.has(a.id)) line(a.id, 'OUT', a.outTotal, `Out of ${a.id}: ${myr(a.outTotal)}`); }
  const nodes = col.flat().map(nd => { const p = pos.get(nd.id); return `<g transform="translate(${p.x} ${p.y})"><rect width="${nw}" height="${nh}" rx="8" fill="var(--surface)" stroke="${nd.alert ? 'var(--fraud)' : 'var(--line)'}" stroke-width="${nd.alert ? 1.6 : 1}"${nd.ghost ? ' stroke-dasharray="4 3"' : ''}/><text x="${nw / 2}" y="15" text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--ink)">${esc(nd.label)}</text><text x="${nw / 2}" y="28" text-anchor="middle" font-size="10.5" fill="var(--muted)">${esc(nd.sub)}</text></g>`; });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Money flow for ${esc(n.id)}: from ${n.inboundSources} outside sources through ${n.size} accounts to ${n.outboundDestinations} outside destinations" style="width:100%;height:auto;display:block">${lines.join('')}${nodes.join('')}</svg>`;
}

/* Shared review panel for mule networks and typology alerts, following BNM's internal STR route:
   analyst raises the internal report, the Compliance Officer establishes suspicion (or records no reasonable grounds) and marks it submitted. */
const MYT = t => t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' }) + ' MYT' : '–';
const CSTATE = { on_track: ['approve', 'On track'], due_today: ['refer', 'Due today'], overdue: ['fraud', 'Overdue'], on_time: ['approve', 'Done on time'], late: ['fraud', 'Done late'], no_policy: ['refer', 'No policy set'], no_clock: ['decline', 'No clock'] };
const cchip = s => CSTATE[s] ? `<span class="chip ${CSTATE[s][0]}">${CSTATE[s][1]}</span>` : '';
function clockHTML(c, st) {
  if (!c) return '';
  const cal = c.calendarLoaded ? '' : ' Weekends only; public holidays are not loaded.';
  let h;
  if (c.clock === 'review') h = c.dueAt ? `Review deadline ${MYT(c.dueAt)} ${c.doneAt ? '· closed ' + MYT(c.doneAt) : ''} ${cchip(c.state)}<br><span class="muted">${c.reviewDays} working days from the internal report${c.reviewSource === 'demo default' ? ' (demo default, not BNM guidance)' : ''}.${cal}</span>` : `No review deadline policy is set ${cchip('no_policy')}<br><span class="muted">BNM expects the bank to set one (para 22.2.2).</span>`;
  else if (c.state === 'no_clock') h = `Submitted before report clocks existed. No deadline was recorded ${cchip('no_clock')}`;
  else h = `Submit by ${MYT(c.dueAt)} ${c.doneAt ? '· submitted ' + MYT(c.doneAt) : ''} ${cchip(c.state)}<br><span class="muted">End of the next working day after suspicion was established.${cal}</span>`;
  return `<p class="clockline">${h}</p>`;
}
function reviewPanel(el, st, c, me, noun, post, paint) {
  const co = me?.role === 'compliance_officer', canReopen = me && (me.role === 'approver' || co || st.by?.id === me.id);
  const run = (text, ok, act, req = true) => ask({ text, required: req, ok, run: reason => post(act, { reason }) }, r => { toast('Saved to the audit log'); paint(r); });
  const who = u => esc(u?.name ?? '');
  const btn = (a, label, ghost) => `<button type="button" data-a="${a}"${ghost ? ' class="ghost"' : ''}>${label}</button>`;
  let head, acts = '';
  if (st.status === 'open') { head = '<span class="muted">No decision yet.</span>'; acts = btn('escalate', 'Raise internal report') + btn('dismiss', 'Dismiss', 1); }
  else if (st.status === 'dismissed') { head = `Dismissed by <b>${who(st.by)}</b>: ${esc(st.reason)}`; }
  else if (st.status === 'escalated') { head = `Internal report raised by <b>${who(st.by)}</b>: ${esc(st.reason)}`; acts = co ? btn('establish', 'Establish suspicion') + btn('no_grounds', 'No reasonable grounds', 1) : '<span class="muted">Waiting for the Compliance Officer to evaluate it.</span>'; }
  else if (st.status === 'suspicion') { head = `Suspicion established by <b>${who(st.suspicionBy)}</b>`; acts = co ? btn('file', 'Mark as submitted') : '<span class="muted">Waiting for the Compliance Officer to submit it.</span>'; }
  else if (st.status === 'no_grounds') { head = `No reasonable grounds, recorded by <b>${who(st.closedBy)}</b>: ${esc(st.closeReason)}<br><span class="muted">Kept on file as BNM requires (para 22.2.3, 22.4.1).</span>`; }
  else { head = `Submitted by <b>${who(st.filedBy)}</b>${st.reference ? ` · reference ${esc(st.reference)}` : ''}`; }
  if (['dismissed', 'escalated', 'no_grounds'].includes(st.status) && canReopen) acts += btn('reopen', 'Reopen', 1);
  el.innerHTML = `<p style="margin-top:0">${head}</p>${clockHTML(c, st)}${acts ? `<div class="actions">${acts}</div>` : ''}`;
  el.querySelectorAll('[data-a]').forEach(b => b.onclick = () => {
    const a = b.dataset.a;
    if (a === 'escalate') run(`Say why this ${noun} should be reported. It goes to the Compliance Officer and starts the review clock.`, 'Raise internal report', a);
    else if (a === 'dismiss') run(`Say why this ${noun} is not suspicious (for example, a verified business pattern). This goes in the audit log.`, 'Dismiss', a);
    else if (a === 'establish') run('Establishing suspicion starts the submission clock: the report is due by the end of the next working day. Add a note if you wish.', 'Establish suspicion', a, false);
    else if (a === 'no_grounds') run('Document why there are no reasonable grounds. It is kept on file even though nothing is submitted.', 'Record no grounds', a);
    else if (a === 'file') run('Mark the report as submitted to BNM. Optional: the reference the reporting system gave you. TraceLane does not submit anything itself.', 'Mark as submitted', a, false);
    else run('Say why this should be reopened.', 'Reopen', a);
  });
}

async function muleCase(id) {
  const c = await api('/mule/' + id), n = c.net, s = c.state, me = meUser();
  crumb(`<a href="#/mule">Mule networks</a> / <b>${esc(id)}</b>`);
  main.innerHTML = `<div class="pagehead"><div><h1>${esc(id)} · ${n.size} account${n.size === 1 ? '' : 's'} <span id="mstate">${mchip(s.status)}</span></h1><p class="sub">${esc(n.firstAt)} to ${esc(n.lastAt)} · ${n.spanDays} days · ${chainBadge(c.chain)}</p></div></div>
    <div class="kpis4"><div class="kpi"><div class="l">Money in</div><div class="v">${myrM(n.inboundTotal)}</div><div class="s">from ${n.inboundSources} outside source${n.inboundSources === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="l">Money out</div><div class="v">${myrM(n.outboundTotal)}</div><div class="s">to ${n.outboundDestinations} outside destination${n.outboundDestinations === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="l">Still held ${info('Money received from outside minus money sent outside. Recovery is only possible while it stays in.')}</div><div class="v">${n.retainedPct}%</div><div class="s">${myr(n.retainedTotal)}</div></div>
      <div class="kpi"><div class="l">Linked by device or phone</div><div class="v">${n.identityLinks.length}</div><div class="s">account pair${n.identityLinks.length === 1 ? '' : 's'}</div></div></div>
    <div class="dash"><div class="left">
      <section class="card"><header><h2>Money flow ${info('Lines are wider when more money moved. Red outlines are accounts that alerted. Hover a line for the amount.')}</h2></header><div class="body">${flowSVG(n)}</div></section>
      <section class="card"><header><h2>Accounts</h2></header><div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Account</span></th><th class="r" scope="col"><span>Score</span></th><th scope="col"><span>Why</span></th></tr></thead><tbody>${n.accounts.map(a => `<tr><td><b>${esc(a.id)}</b><br><span class="muted">${esc(a.holder)} · ${a.kind === 'business' ? 'business' : 'retail'} · ${a.ageDays} days old</span></td><td class="r"><b>${a.score}</b></td><td><ul class="why">${a.signals.map(x => `<li>${esc(x.text)} <span class="muted">(${x.points > 0 ? '+' : '−'}${Math.abs(x.points)})</span></li>`).join('')}</ul></td></tr>`).join('')}</tbody></table></div></section></div>
    <div class="right"><div id="ask"></div>
      <section class="card"><header><h2>Review ${info('An analyst raises an internal report or dismisses with a reason. The Compliance Officer then establishes suspicion or records that there are no reasonable grounds, and marks the report submitted. Deadlines run in working days. Everything is written to the audit log.')}</h2></header><div class="body" id="mdecide"></div></section>
      <section class="card"><header><h2>Suspicious transaction report draft ${info('Drafted only from the facts on this page. Every figure and account number in it is checked against those facts. It is a draft for the compliance officer, never filed automatically.')}</h2></header><div class="body"><button type="button" id="genstr">Draft report</button><div id="strbody"></div></div></section>
      <section class="card"><header><h2>Activity</h2></header><div class="body" id="mact"></div></section></div></div>`;
  const post = (act, body) => api(`/mule/${id}/review`, { method: 'POST', body: JSON.stringify({ action: act, ...body }) });
  const paint = cs => {
    document.querySelector('#mstate').innerHTML = mchip(cs.state.status);
    document.querySelector('#mact').innerHTML = activityHTML(cs.events, true);
    reviewPanel(document.querySelector('#mdecide'), cs.state, cs.clock, me, 'network', post, paint);
  };
  paint(c);
  document.querySelector('#genstr').onclick = async e => {
    e.target.disabled = true;
    try {
      const out = await api(`/mule/${id}/str`, { method: 'POST', body: '{}' });
      document.querySelector('#strbody').innerHTML = `<p class="muted" style="margin:10px 0 0;font-size:12.5px">Written by: ${esc(out.provider)} · ${out.grounding.ok ? 'Every figure traced to the evidence' : 'Not fully grounded: ' + esc(out.grounding.unsupported.join(', '))}</p><pre class="draft">${esc(out.text)}</pre><button type="button" class="ghost sm" id="cpstr">Copy</button>`;
      document.querySelector('#cpstr').onclick = () => navigator.clipboard?.writeText(out.text).then(() => toast('Copied'));
      paint(await api('/mule/' + id));
    } catch (x) { toast(x.message); }
    e.target.disabled = false;
  };
}


/* ------------------------------------------------------------------ typology alerts (AML) */
const SEV = { high: ['fraud', 'High'], medium: ['refer', 'Medium'], low: ['decline', 'Low'] };
const sevChip = a => `<span class="chip ${SEV[a.severity][0]}">${SEV[a.severity][1]} · ${a.score}</span>`;
const amlMetric = a => a.total != null ? myr(a.total) : a.typology === 'sanctions' ? (a.hops === 0 ? 'Direct name match' : 'Shared phone or device') : a.typology === 'hidden_ownership' ? `${Math.round(a.effective * 100)}% owned` : `${a.count} customers`;
const FIT = { close: 'Matches', partial: 'Partly matches' };
const bnmHTML = (b, doc) => !b ? '' : `${b.flags.length ? `<ul class="why">${b.flags.map(f => `<li><b>${esc(f.id.replace('A4a-', 'Appendix 4a, item '))}</b> <span class="muted">(${FIT[f.fit]})</span><br>${esc(f.text)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:0 0 6px">No matching example in Appendix 4a.</p>'}${b.note ? `<p class="muted" style="margin:6px 0 0">${esc(b.note)}</p>` : ''}`;
const aq = days => days ? `?days=${days}` : '';
/* ------------------------------------------------------------------ AI-assisted drafts, review order and graph questions
   Server side: ai/provider.mjs (OpenAI or Bedrock, off by default) and aml/ai.mjs. Every result says which writer produced it. */
const aiLine = out => `<p class="muted" style="margin:10px 0 0;font-size:12.5px">Written by: ${esc(out.provider)}${out.ai ? ' · ' + esc(out.ai.provider) + ' ' + esc(out.ai.model) : ''} · ${out.grounding.ok ? 'every figure and identifier traced to the evidence' : 'not fully grounded: ' + esc(out.grounding.unsupported.join(', '))}. Read it before using it.</p>`;
const draftsCard = () => `<section class="card"><header><h2>Drafts ${info('A case note or a suspicious transaction report draft, written only from the facts on this page. A fixed template writes it unless an AI service is connected. AI text is used only if every figure and identifier in it is in the evidence. Nothing is filed: the Compliance Officer decides.')}</h2></header><div class="body"><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="ghost sm" data-draft="note">Case note</button><button type="button" data-draft="str">Draft report</button></div><div id="draftbody"></div></div></section>`;
function wireDrafts(path) {
  main.querySelectorAll('[data-draft]').forEach(b => b.onclick = async () => {
    const label = b.textContent; b.disabled = true; b.textContent = 'Drafting…';
    try {
      const out = await api(path, { method: 'POST', body: JSON.stringify({ kind: b.dataset.draft }) });
      document.querySelector('#draftbody').innerHTML = aiLine(out) + `<pre class="draft">${esc(out.text)}</pre><button type="button" class="ghost sm" id="cpdraft">Copy</button>`;
      document.querySelector('#cpdraft').onclick = () => navigator.clipboard?.writeText(out.text).then(() => toast('Copied'));
    } catch (x) { toast(x.message); }
    b.disabled = false; b.textContent = label;
  });
}
const triageCard = () => `<section class="card" style="margin-bottom:14px"><header><h2>Suggested review order ${info('Open cases and alerts ordered by report clock, then score. A fixed rule orders them unless an AI service is connected, and then it may reorder and explain. It is a suggestion: nothing is closed, dismissed or escalated.')}</h2></header><div class="body"><button type="button" class="ghost sm" id="gotriage">Suggest an order</button><div id="triagebody"></div></div></section>`;
function wireTriage() {
  const b = document.querySelector('#gotriage'); if (!b) return;
  b.onclick = async () => {
    b.disabled = true; b.textContent = 'Working…';
    try {
      const out = await api('/aml/triage', { method: 'POST', body: '{}' });
      document.querySelector('#triagebody').innerHTML = aiLine(out) + (out.items.length ? `<ol class="why" style="margin-top:10px">${out.items.map(i => `<li><a href="#/${i.kind === 'case' ? 'cases' : 'aml'}/${encodeURIComponent(i.id)}">${esc(i.id)}</a> <span class="muted">· ${i.kind} · score ${i.score}</span><br>${esc(i.reason)}</li>`).join('')}</ol>` : '<p class="muted">Nothing is open.</p>') + `<p class="muted" style="font-size:12.5px;margin:6px 0 0">${esc(out.note)}</p>`;
    } catch (x) { toast(x.message); }
    b.disabled = false; b.textContent = 'Suggest an order';
  };
}
function askCard() {
  const st = S.status, why = !st.ai ? 'No AI service is connected (set TRACELANE_AI to openai or bedrock).' : st.mode?.aml !== 'neo4j' ? 'Needs the AML pages on Neo4j (TRACELANE_GRAPH=neo4j). The in-memory engine has no query language.' : '';
  return `<section class="card" style="margin-bottom:14px"><header><h2>Ask the graph ${info('Type a question. An AI service writes one read-only Cypher query, which is checked, shown to you and run against Neo4j with a time limit. The query is logged. Check that it answers what you meant.')}</h2></header><div class="body">
    ${why ? `<p class="muted" style="margin:0">${esc(why)}</p>` : `<div style="display:flex;gap:8px;flex-wrap:wrap"><input type="text" id="askq" maxlength="500" style="flex:1;min-width:200px" placeholder="e.g. Which customers own more than three accounts?" aria-label="Question for the graph"><button type="button" id="askgo">Ask</button></div><div id="askout"></div>`}</div></section>`;
}
function wireAsk() {
  const go = document.querySelector('#askgo'); if (!go) return;
  const run = async () => {
    const q = document.querySelector('#askq').value, box = document.querySelector('#askout'); go.disabled = true; go.textContent = 'Asking…';
    try {
      const out = await api('/aml/ask', { method: 'POST', body: JSON.stringify({ question: q }) });
      const cell = v => v == null ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      box.innerHTML = `<p class="muted" style="margin:10px 0 4px;font-size:12.5px">Query written by ${esc(out.ai.provider)} ${esc(out.ai.model)}${out.ran ? '' : ' and <b>not run</b>: ' + esc(out.reason)}</p><pre class="draft">${esc(out.cypher)}</pre>`
        + (out.ran ? (out.rows.length ? `<div class="tablewrap flat"><table class="dense"><thead><tr>${out.columns.map(c => `<th scope="col"><span>${esc(c)}</span></th>`).join('')}</tr></thead><tbody>${out.rows.map(r => `<tr>${out.columns.map(c => `<td>${esc(cell(r[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${out.truncated ? '<p class="muted">Showing the first 100 rows.</p>' : ''}` : '<p class="muted">The query ran and returned no rows.</p>') + `<p class="muted" style="font-size:12.5px">${esc(out.note)}</p>` : '');
    } catch (x) { toast(x.message); }
    go.disabled = false; go.textContent = 'Ask';
  };
  go.onclick = run; document.querySelector('#askq').onkeydown = e => { if (e.key === 'Enter') run(); };
}

async function amlAlerts() {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? ''), days = +q.get('days') || 0, typ = q.get('type') || '';
  const j = await api('/aml?days=' + days), sc = j.score, T = Object.fromEntries(j.types.map(t => [t.id, t]));
  const rows = j.alerts.filter(a => !typ || a.typology === typ), open = j.alerts.filter(a => a.status === 'open').length;
  main.innerHTML = `<div class="pagehead"><div><h1>Typology alerts ${info('Seven money-laundering and risk patterns found in a synthetic bank: structuring, circular flow, layering chains, mule accounts, sanctions exposure, hidden ownership and shared phones or devices. Each alert shows the evidence behind it. A person reviews every one.')}</h1><p class="sub">Synthetic bank · source: ${j.source.short} · ${j.stats.customers.toLocaleString()} customers · ${j.stats.transfers.toLocaleString()} transfers · judged as of ${day(j.asOf)} · ${chainBadge(j.chain)}</p></div>
      <label class="muted" style="display:flex;align-items:center;gap:8px;font-size:13px">Judge as of <select id="amldays" aria-label="Judge as of">${j.replayDays.map(d => `<option value="${d}"${d === days ? ' selected' : ''}>${d ? d + ' days ago' : 'Today'}</option>`).join('')}</select> ${info('Replays the rules using only what was known on that date. Activity and watchlist entries from later are not counted.')}</label></div>
    <div class="kpis4"><div class="kpi"><div class="l">Alerts ${info('Open means no decision yet.')}</div><div class="v ${open ? 'bad' : ''}">${j.alerts.length}</div><div class="s">${open} open</div></div>
      <div class="kpi"><div class="l">Planted patterns found ${info('The demo bank was written by us with patterns planted in it, so we can check the rules find them. When judging as of an earlier date, later patterns are not expected yet.')}</div><div class="v">${sc.found} / ${sc.planted}</div><div class="s">${days ? 'later activity not yet visible' : 'misses are listed below if any'}</div></div>
      <div class="kpi"><div class="l">Look-alikes wrongly flagged ${info('Ordinary-looking cases built to resemble each pattern, such as a busy shop or a family sharing a phone. They should not alert.')}</div><div class="v ${sc.decoysFlagged.length ? 'bad' : ''}">${sc.decoysFlagged.length}</div><div class="s">of ${sc.decoys} decoys</div></div>
      <div class="kpi"><div class="l">Alerts on ordinary customers</div><div class="v ${sc.unexplained.length ? 'bad' : ''}">${sc.unexplained.length}</div><div class="s">not in the planted set</div></div></div>
    ${sc.missed.length && !days ? `<section class="card" style="margin-bottom:14px"><div class="body"><b>Planted but not found:</b> ${sc.missed.map(m => esc(T[m.typology].label + (m.note ? ' (' + m.note + ')' : ''))).join('; ')}</div></section>` : ''}
    ${askCard()}
    <div class="toolbar chips2" role="group" aria-label="Filter by pattern"><a class="pill${typ ? '' : ' on'}" href="#/aml${aq(days)}">All</a>${j.types.map(t => `<a class="pill${typ === t.id ? ' on' : ''}" href="#/aml?type=${t.id}${days ? '&days=' + days : ''}">${esc(t.label)}</a>`).join('')}</div>
    ${rows.length ? `<div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>Score</span></th><th scope="col"><span>Pattern</span></th><th scope="col"><span>What was found</span></th><th scope="col"><span>Size</span></th><th scope="col"><span>Status</span></th></tr></thead><tbody>${rows.map(a => `<tr class="click" data-go="${encodeURIComponent(a.id)}"><td>${sevChip(a)}</td><td><a href="#/aml/${encodeURIComponent(a.id)}${aq(days)}"><b>${esc(T[a.typology].label)}</b></a><br><span class="muted">${esc(a.owners.join(', ') || a.key)}</span></td><td>${esc(a.summary)}</td><td>${esc(amlMetric(a))}</td><td>${mchip(a.status)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="panel empty muted">No alerts for this filter and date.</div>'}
    <p class="tbl-note">Synthetic data. The structuring rule uses BNM’s RM25,000 daily cash threshold; other thresholds are starting values, not a bank’s policy. Screening matches names on a synthetic list only.</p>`;
  wireAsk();
  main.querySelectorAll('[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = '#/aml/' + r.dataset.go + aq(days); });
  document.querySelector('#amldays').onchange = e => { const d = +e.target.value; location.hash = '#/aml' + (typ || d ? '?' : '') + [typ ? 'type=' + typ : '', d ? 'days=' + d : ''].filter(Boolean).join('&'); };
}

// Circular layouts for the evidence: accounts and transfers, or customers, ownership and shared identifiers.
const svgText = (x, y, t, o = '') => `<text x="${x}" y="${y}" text-anchor="middle" font-size="11" ${o}>${esc(t)}</text>`;
const AML_TONE = n => n.kind === 'cash' ? ['var(--muted)', 'var(--surface)', '3 2'] : n.type === 'listed' ? ['var(--fraud)', 'color-mix(in srgb,var(--fraud) 12%,var(--surface))', '4 2'] : n.type === 'identifier' ? ['var(--muted)', 'var(--surface)', '3 2'] : (n.risk === 'high' || n.flag === 'risk') ? ['var(--fraud)', 'color-mix(in srgb,var(--fraud) 12%,var(--surface))', ''] : (n.pep || n.flag === 'pep') ? ['var(--refer-fill)', 'color-mix(in srgb,var(--refer-fill) 16%,var(--surface))', ''] : ['var(--accent)', 'var(--surface)', ''];
function amlGraphSVG(nodes, edges, mode) {
  const W = 640, H = mode === 'money' ? 380 : 400, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - (mode === 'money' ? 60 : 70), k = mode === 'money' ? 1.25 : 1.3;
  const order = mode === 'money' ? [...new Set(edges.flatMap(e => [e.source, e.target]))] : nodes.map(n => n.id);
  const pos = new Map(order.map((id, i) => { const t = (i / order.length) * 2 * Math.PI - Math.PI / 2; return [id, { x: cx + R * k * Math.cos(t), y: cy + R * Math.sin(t) }]; }));
  const pairs = new Map(), size = new Map(), key = e => [e.source, e.target].sort().join('|');
  for (const e of edges) size.set(key(e), (size.get(key(e)) ?? 0) + 1);
  const paths = edges.map(e => {
    const a = pos.get(e.source), b = pos.get(e.target); if (!a || !b) return '';
    const n = pairs.get(key(e)) ?? 0; pairs.set(key(e), n + 1);
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, off = mode === 'money' ? 14 + n * 14 : 0;
    const x1 = a.x + ux * 22, y1 = a.y + uy * 22, x2 = b.x - ux * 24, y2 = b.y - uy * 24, mx = (x1 + x2) / 2 - uy * off, my = (y1 + y2) / 2 + ux * off;
    const text = mode === 'money' ? (edges.length <= 14 && size.get(key(e)) <= 3 ? (e.amount >= 1000 ? (e.amount / 1000).toFixed(1) + 'k' : String(Math.round(e.amount))) : '') : e.label;
    return `<path d="M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}" fill="none" stroke="var(--accent)" stroke-width="1.6" opacity=".8" marker-end="url(#aah)"/>${text ? svgText((x1 + 2 * mx + x2) / 4, (y1 + 2 * my + y2) / 4 - (mode === 'money' ? 0 : 4), text, 'font-weight="650" fill="var(--ink)" stroke="var(--surface2)" stroke-width="3" paint-order="stroke"') : ''}`;
  }).join('');
  const dots = nodes.map(n => {
    const p = pos.get(n.id); if (!p) return '';
    const [stroke, fill, dash] = AML_TONE(n), box = n.type === 'company' || n.type === 'listed', tag = mode === 'money' ? (n.kind === 'cash' ? 'CASH' : n.id.replace('AC-', '')) : ({ person: 'P', company: 'Co', listed: n.sub === 'PEP' ? 'PEP' : 'SAN', identifier: n.sub === 'device' ? 'dev' : n.sub === 'phone' ? 'tel' : 'adr' })[n.type];
    const sub = mode === 'money' ? (n.kind === 'cash' ? '' : (n.owner ?? '').slice(0, 18)) : (n.name.length > 24 ? n.name.slice(0, 23) + '…' : n.name);
    const shape = box ? `<rect x="-18" y="-15" width="36" height="30" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>` : `<circle r="${n.type === 'identifier' ? 13 : 17}" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
    return `<g transform="translate(${p.x} ${p.y})">${shape}${svgText(0, 4, tag, 'font-weight="600" fill="var(--ink)"')}${sub ? svgText(0, 33, sub, 'fill="var(--muted)"') : ''}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${mode === 'money' ? 'Transfers between the accounts in this alert' : 'Relationships between the parties in this alert'}" style="width:100%;height:auto;display:block;background:var(--surface2);border-radius:10px"><defs><marker id="aah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 8 4 0 8z" fill="var(--accent)"/></marker></defs>${paths}${dots}</svg>`;
}
async function amlCase(id) {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? ''), days = +q.get('days') || 0, enc = encodeURIComponent(id);
  const d = await api(`/aml/${enc}${aq(days)}`), a = d.alert, me = meUser(), money = !d.network, label = (nodes, i) => { const n = nodes.find(x => x.id === i); return !n ? i : n.kind === 'cash' ? 'Cash deposits' : `${n.owner ?? '?'} (${n.id})`; };
  const typeLabel = { structuring: 'Structuring', cycle: 'Circular flow', layering: 'Layering chain', mule: 'Mule account', sanctions: 'Sanctions exposure', hidden_ownership: 'Hidden ownership', id_ring: 'Shared identifier ring' }[a.typology];
  crumb(`<a href="#/aml${aq(days)}">Typology alerts</a> / <b>${esc(typeLabel)}</b>`);
  main.innerHTML = `<div class="pagehead"><div><h1>${esc(typeLabel)} <span id="mstate">${mchip(d.state.status)}</span></h1><p class="sub">${esc(a.id)} · judged as of ${day(a.asOf)} · ${chainBadge(d.chain)}</p></div></div>
    <div class="dash"><div class="left">
      <section class="card"><header><h2>What was found ${info('A plain statement of the rule that fired. Every point in the score comes from this evidence.')}</h2><span class="grow"></span>${sevChip(a)}</header><div class="body"><p style="margin:0 0 8px">${esc(a.summary)}</p>${a.highRisk ? '<p class="muted" style="margin:0">A high-risk or politically exposed owner is involved (+10 points).</p>' : ''}</div></section>
      <section class="card"><header><h2>BNM policy mapping ${info('Which examples in Bank Negara’s AML/CFT policy document this rule relates to. A mapping for a reviewer to check, not a claim of compliance: each bank sets its own red flags.')}</h2></header><div class="body">${bnmHTML(d.bnm)}<p class="muted" style="margin:8px 0 0;font-size:12.5px">${esc(d.bnmDoc.name)} · ${esc(d.bnmDoc.ref)} · issued ${esc(d.bnmDoc.issued)}</p></div></section>
      <section class="card"><header><h2>${money ? 'Money trail' : 'Connections'} ${info(money ? 'Accounts in a circle, transfers as arrows with amounts. Red outlines are high-risk owners, amber politically exposed, dashed is cash.' : 'Persons are circles, companies squares. Dashed red is a watchlist entry, dashed grey a phone, device or address.')}</h2></header><div class="body">${amlGraphSVG(money ? d.nodes : d.network.nodes, money ? d.edges : d.network.edges, money ? 'money' : 'net')}</div></section>
      <section class="card"><header><h2>${money ? d.edges.length + ' transfers' : d.network.nodes.length + ' parties'}</h2></header><div class="tablewrap flat"><table class="dense">${money
        ? `<thead><tr><th scope="col"><span>When</span></th><th scope="col"><span>From</span></th><th scope="col"><span>To</span></th><th class="r" scope="col"><span>Amount</span></th></tr></thead><tbody>${d.edges.map(e => `<tr><td>${ago(e.at)}</td><td>${esc(label(d.nodes, e.source))}</td><td>${esc(label(d.nodes, e.target))}</td><td class="r">${myr(e.amount)}</td></tr>`).join('')}</tbody>`
        : `<thead><tr><th scope="col"><span>Name</span></th><th scope="col"><span>Type</span></th><th scope="col"><span>Detail</span></th></tr></thead><tbody>${d.network.nodes.map(n => `<tr><td>${esc(n.name)}</td><td>${({ person: 'Customer', company: 'Company', listed: 'Watchlist', identifier: 'Identifier' })[n.type]}</td><td>${esc(n.sub || '')}</td></tr>`).join('')}</tbody>`}</table></div></section></div>
    <div class="right"><div id="ask"></div>
      <section class="card"><header><h2>Review ${info('An analyst raises an internal report or dismisses with a reason. The Compliance Officer then establishes suspicion or records that there are no reasonable grounds, and marks the report submitted. Deadlines run in working days. Everything is written to the audit log.')}</h2></header><div class="body" id="mdecide"></div></section>
      ${draftsCard()}
      <section class="card"><header><h2>Activity</h2></header><div class="body" id="mact"></div></section>
      <section class="card"><header><h2>How it was found ${info('The rule behind this alert, as the Neo4j query written for it in the earlier build. It is shown for reference; this app runs the same rule in memory.')}</h2></header><div class="body"><details><summary>Show the Cypher</summary><pre>${esc(d.cypher)}</pre><pre>${esc(JSON.stringify(d.params, null, 1))}</pre></details></div></section></div></div>`;
  const post = (act, body) => api(`/aml/${enc}/review${aq(days)}`, { method: 'POST', body: JSON.stringify({ action: act, ...body }) });
  const paint = cs => {
    document.querySelector('#mstate').innerHTML = mchip(cs.state.status);
    document.querySelector('#mact').innerHTML = activityHTML(cs.events, true);
    if (d.inCase && cs.state.status === 'open') document.querySelector('#mdecide').innerHTML = `<p style="margin:0">This alert is part of a case of ${d.inCase.size} alerts. It is reviewed there, once, for all of them.</p><div class="actions"><a class="btn" href="#/cases/${encodeURIComponent(d.inCase.id)}">Open the case</a></div>`;
    else reviewPanel(document.querySelector('#mdecide'), cs.state, cs.clock, me, 'alert', post, paint);
  };
  paint(d);
  wireDrafts(`/aml/${enc}/narrative${aq(days)}`);
}

/* ------------------------------------------------------------------ cases: alerts grouped by what they share */
async function amlCases() {
  const j = await api('/aml/cases'), grouped = j.cases.reduce((n, c) => n + c.alerts.length, 0), open = j.cases.filter(c => c.status === 'open').length;
  main.innerHTML = `<div class="pagehead"><div><h1>Cases ${info('Alerts about the same customer, account, phone or device are grouped into one case, so they are reviewed and reported once. A case is only grouped on strong links. A shared counterparty is shown as context, and an entity that touches too many alerts is ignored.')}</h1><p class="sub">Source: ${j.source.short} · ${j.alerts} alerts → ${j.cases.length} case${j.cases.length === 1 ? '' : 's'} and ${j.standalone.length} standing alone · judged as of ${day(j.asOf)} · ${chainBadge(j.chain)}</p></div></div>
    <div class="kpis4"><div class="kpi"><div class="l">Alerts</div><div class="v">${j.alerts}</div><div class="s">before grouping</div></div>
      <div class="kpi"><div class="l">Cases ${info('Two or more alerts joined by a strong link.')}</div><div class="v">${j.cases.length}</div><div class="s">${open} with no decision</div></div>
      <div class="kpi"><div class="l">Alerts in a case</div><div class="v">${grouped}</div><div class="s">review once per case</div></div>
      <div class="kpi"><div class="l">Standing alone ${info('Alerts with no strong link to another alert. They are reviewed on their own, as before.')}</div><div class="v">${j.standalone.length}</div><div class="s"><a href="#/aml">Open typology alerts →</a></div></div></div>
    ${triageCard()}
    ${j.cases.length ? `<div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>Score</span></th><th scope="col"><span>Case</span></th><th scope="col"><span>Patterns</span></th><th scope="col"><span>Why grouped</span></th><th scope="col"><span>Status</span></th></tr></thead><tbody>${j.cases.map(c => `<tr class="click" data-go="${encodeURIComponent(c.id)}"><td>${sevChip(c)}</td><td><a href="#/cases/${encodeURIComponent(c.id)}"><b>${c.alerts.length} alerts</b></a><br><span class="muted">${esc(c.customers.slice(0, 3).join(', '))}${c.customers.length > 3 ? ` +${c.customers.length - 3}` : ''}</span></td><td>${c.typologies.map(t => esc(AML_LABEL[t])).join(', ')}</td><td>${esc(c.why.slice(0, 2).map(w => w.text).join('; '))}${c.why.length > 2 ? ` +${c.why.length - 2} more` : ''}</td><td>${mchip(c.status)}${c.newSince.length ? ` <span class="chip refer">${c.newSince.length} new</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="panel empty muted">No alerts are linked yet.</div>'}
    ${j.hubs.length ? `<p class="tbl-note">Not grouped on, because they touch too many alerts: ${j.hubs.map(h => esc(h.text) + ' (' + h.alerts + ')').join(', ')}.</p>` : ''}
    <p class="tbl-note">Synthetic data. Grouping limits are starting values, not tuned on real alerts. No claim is made about analyst time saved.</p>`;
  wireTriage();
  main.querySelectorAll('[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a')) location.hash = '#/cases/' + r.dataset.go; });
}
const AML_LABEL = { structuring: 'Structuring', cycle: 'Circular flow', layering: 'Layering chain', mule: 'Mule account', sanctions: 'Sanctions exposure', hidden_ownership: 'Hidden ownership', id_ring: 'Shared identifier ring' };

// alerts on the left, the things they share on the right; a line means "this alert involves this"
function caseGraphSVG(c) {
  const rows = Math.max(c.members.length, c.why.length), H = Math.max(160, rows * 52 + 30), W = 640, x1 = 150, x2 = 490;
  const ay = i => 30 + (H - 60) * (c.members.length === 1 ? .5 : i / (c.members.length - 1)), ey = i => 30 + (H - 60) * (c.why.length === 1 ? .5 : i / (c.why.length - 1));
  const at = new Map(c.members.map((m, i) => [m.id, ay(i)]));
  const lines = c.why.map((w, j) => w.alerts.map(a => at.has(a) ? `<path d="M${x1 + 62} ${at.get(a)} C${(x1 + x2) / 2} ${at.get(a)} ${(x1 + x2) / 2} ${ey(j)} ${x2 - 70} ${ey(j)}" fill="none" stroke="var(--accent)" stroke-opacity=".6" stroke-width="1.6"/>` : '').join('')).join('');
  const left = c.members.map((m, i) => `<g transform="translate(${x1 - 62} ${ay(i) - 17})"><rect width="124" height="34" rx="8" fill="var(--surface)" stroke="${m.severity === 'high' ? 'var(--fraud)' : 'var(--line)'}" stroke-width="${m.severity === 'high' ? 1.6 : 1}"/>${svgText(62, 14, m.typologyLabel, 'font-weight="600" fill="var(--ink)"')}${svgText(62, 27, String(m.score) + ' · ' + (m.owners[0] ?? '').slice(0, 16), 'fill="var(--muted)" font-size="10"')}</g>`).join('');
  const right = c.why.map((w, j) => `<g transform="translate(${x2 - 70} ${ey(j) - 16})"><rect width="160" height="32" rx="16" fill="var(--surface)" stroke="var(--muted)" stroke-dasharray="${w.kind === 'customer' || w.kind === 'account' ? '' : '3 2'}"/>${svgText(80, 13, w.kind, 'fill="var(--muted)" font-size="10"')}${svgText(80, 26, w.text.length > 24 ? w.text.slice(0, 23) + '…' : w.text, 'font-weight="600" fill="var(--ink)"')}</g>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${c.members.length} alerts joined by ${c.why.length} shared customers, accounts or devices" style="width:100%;height:auto;display:block;background:var(--surface2);border-radius:10px">${lines}${left}${right}</svg>`;
}
async function caseView(id) {
  const d = await api('/aml/cases/' + encodeURIComponent(id)), c = d.case, me = meUser(), enc = encodeURIComponent(c.id);
  crumb(`<a href="#/cases">Cases</a> / <b>${c.members.length} alerts</b>`);
  main.innerHTML = `<div class="pagehead"><div><h1>Case of ${c.members.length} alerts <span id="mstate">${mchip(d.state.status)}</span></h1><p class="sub">${esc(c.customers.slice(0, 4).join(', '))} · ${c.typologies.map(t => AML_LABEL[t]).join(', ')} · ${chainBadge(d.chain)}</p></div></div>
    ${c.newSince.length ? `<section class="card" style="margin-bottom:14px"><div class="body"><b>${c.newSince.length} alert${c.newSince.length === 1 ? ' was' : 's were'} added after this case was first reviewed.</b> They are marked below. The recorded decision covers only the alerts that were in the case when it was made.</div></section>` : ''}
    ${c.alsoReviewed.length ? `<section class="card" style="margin-bottom:14px"><div class="body"><b>This case now includes alerts from other reviewed cases</b> (${c.alsoReviewed.map(esc).join(', ')}). The earliest one’s decision is shown. Check the others before relying on it.</div></section>` : ''}
    <div class="dash"><div class="left">
      <section class="card"><header><h2>Why these are one case ${info('Each line joins an alert to a customer, account, phone or device it involves. Only links shared by two or more alerts group them. Solid outlines are customers and accounts; dashed are phones and devices.')}</h2><span class="grow"></span>${sevChip(c)}</header><div class="body">${caseGraphSVG(c)}
        <ul class="why" style="margin-top:12px">${c.why.map(w => `<li><b>${esc(w.text)}</b> <span class="muted">(${esc(w.kind)}) joins ${w.alerts.length} alerts</span></li>`).join('')}</ul>
        ${c.weak.length ? `<p class="muted" style="margin:8px 0 0">Also in common, but not used to group: ${c.weak.map(w => esc(w.text)).join(', ')} (counterparty accounts).</p>` : ''}
        <p class="muted" style="margin:8px 0 0;font-size:12.5px">Case score is the highest alert score plus ${d.params.typologyBonus} for each extra pattern, capped at 100. A starting value, not a tuned one.</p></div></section>
      <section class="card"><header><h2>${c.members.length} alerts in this case</h2></header><div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Pattern</span></th><th scope="col"><span>What was found</span></th><th scope="col"><span>Own status</span></th><th scope="col"><span></span></th></tr></thead><tbody>${c.members.map(m => `<tr><td>${sevChip(m)}<br><a href="#/aml/${encodeURIComponent(m.id)}"><b>${esc(m.typologyLabel)}</b></a>${c.newSince.includes(m.id) ? ' <span class="chip refer">new</span>' : ''}<br><span class="muted">${esc(m.owners.join(', ') || m.key)}</span></td><td>${esc(m.summary)}</td><td>${mchip(m.ownStatus)}</td><td>${me && c.members.length > 2 ? `<button type="button" class="ghost sm" data-split="${esc(m.id)}">Not related</button>` : ''}</td></tr>`).join('')}</tbody></table></div></section></div>
    <div class="right"><div id="ask"></div>
      <section class="card"><header><h2>Review ${info('One review for the whole case. An analyst raises an internal report or dismisses it with a reason. The Compliance Officer then establishes suspicion or records no reasonable grounds, and marks the report submitted. Everything is written to the audit log.')}</h2></header><div class="body" id="mdecide"></div></section>
      ${draftsCard()}
      <section class="card"><header><h2>Activity</h2></header><div class="body" id="mact"></div></section></div></div>`;
  const post = (act, body) => api(`/aml/cases/${enc}/review`, { method: 'POST', body: JSON.stringify({ action: act, ...body }) });
  const paint = cs => {
    document.querySelector('#mstate').innerHTML = mchip(cs.state.status);
    document.querySelector('#mact').innerHTML = activityHTML(cs.events, true);
    reviewPanel(document.querySelector('#mdecide'), cs.state, cs.clock, me, 'case', post, paint);
  };
  paint(d);
  wireDrafts(`/aml/cases/${enc}/narrative`);
  main.querySelectorAll('[data-split]').forEach(b => b.onclick = () => ask({ text: 'Say why this alert does not belong with the others. It will not be grouped again, and the reason goes in the audit log. Its own review still works.', required: true, ok: 'Split off', run: reason => api(`/aml/cases/${enc}/split`, { method: 'POST', body: JSON.stringify({ alertId: b.dataset.split, reason }) }) }, () => { toast('Saved to the audit log'); route(); }));
}

/* ------------------------------------------------------------------ reports due */
async function reportsDue() {
  const d = await api('/reports-due'), t = d.tiles, me = meUser();
  const kpi = (l, v, s, tip, hot) => `<div class="kpi"><div class="l">${l} ${info(tip)}</div><div class="v ${hot && v ? 'bad' : ''}">${v}</div><div class="s">${s}</div></div>`;
  const link = r => r.kind === 'case' ? '#/cases/' + encodeURIComponent(r.id) : r.kind === 'aml' ? '#/aml/' + encodeURIComponent(r.id) : '#/mule/' + encodeURIComponent(r.id);
  const what = r => r.status === 'escalated' ? 'Waiting for the Compliance Officer' : r.status === 'suspicion' ? 'Suspicion established, not yet submitted' : r.status === 'filed' ? 'Submitted' : 'No reasonable grounds';
  main.innerHTML = `<div class="pagehead"><div><h1>Reports due</h1><p class="sub">Internal suspicious transaction reports and their deadlines · ${chainBadge(d.chain)}</p></div></div>
    <div class="kpis4">${kpi('Overdue', t.overdue, 'past the deadline', 'Open reports past their deadline.', true)}${kpi('Due today', t.dueToday, 'deadline is today', 'Open reports whose deadline falls today, Malaysia time.', true)}
      ${kpi('Waiting for officer', t.waitingReview, 'not yet evaluated', 'Raised by an analyst, not yet evaluated by the Compliance Officer.')}${kpi('Submitted late', t.submittedLate, 'after the deadline', 'Reports marked submitted after the end of the next working day from suspicion.', true)}</div>
    <section class="card" style="margin-top:16px"><header><h2>How the clocks work ${info('BNM para 22.2.6: the Compliance Officer submits within the next working day from the date suspicion is established. Para 22.2.2: the bank sets how long the officer may take to review an internal report. This page records and flags. It never submits anything to BNM.')}</h2></header>
      <div class="body"><ul class="why"><li><b>Submission clock</b>: ends at the end of the next working day after the officer establishes suspicion. This reading of the rule is not yet confirmed with BNM.</li>
      <li><b>Review clock</b>: ${d.policy.reviewDays == null ? '<b>no policy is set</b>, so no review deadline is shown and nothing is assumed.' : `${d.policy.reviewDays} working days from the internal report (${esc(d.policy.source)}${d.policy.source === 'demo default' ? ': a demo value, not BNM guidance' : ''}).`}</li>
      <li><b>Working days</b>: ${esc(d.calendar.note)}${d.calendar.loaded ? '' : ' Deadlines can be a day early if a public holiday falls inside them.'}</li></ul></div></section>
    <section class="card" style="margin-top:16px"><header><h2>${d.rows.length} report${d.rows.length === 1 ? '' : 's'}</h2></header>${d.rows.length ? `<div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Case</span></th><th scope="col"><span>Status</span></th><th scope="col"><span>Clock started</span></th><th scope="col"><span>Deadline</span></th><th scope="col"><span>State</span></th><th scope="col"><span>Owner</span></th></tr></thead><tbody>
      ${d.rows.map(r => `<tr class="click" data-href="${link(r)}"><td><a href="${link(r)}"><b>${esc(r.title)}</b></a><br><span class="muted">${esc(r.id)}</span></td><td>${what(r)}${r.reference ? `<br><span class="muted">Ref ${esc(r.reference)}</span>` : ''}</td><td>${MYT(r.startedAt)}</td><td>${r.dueAt ? MYT(r.dueAt) : '–'}</td><td>${cchip(r.state)}</td><td>${esc(r.owner ?? '–')}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="body"><p class="muted" style="margin:0">No internal reports yet. When an analyst raises one from a mule network or typology alert, its clock appears here.</p></div>'}</section>
    <p class="foot">${me?.role === 'compliance_officer' ? 'You are signed in as the Compliance Officer. Open a case to evaluate or submit it.' : 'Only the Compliance Officer can establish suspicion or mark a report submitted.'} Synthetic data.</p>`;
  main.querySelectorAll('tr.click').forEach(tr => tr.onclick = e => { if (!e.target.closest('a')) location.hash = tr.dataset.href; });
}

/* ------------------------------------------------------------------ dealer concentration */
const DLEVEL = { review: ['fraud', 'Review'], watch: ['refer', 'Watch'], normal: ['decline', 'No signal'] };
async function dealers() {
  const j = await api('/dealers'), rows = j.rows, p = j.portfolio, ck = j.check, rv = rows.filter(r => r.level === 'review').length, wt = rows.filter(r => r.level === 'watch').length;
  crumb('<b>Dealers</b>');
  main.innerHTML = `<div class="pagehead"><div><h1>Dealers ${info('Shows which dealers keep introducing applicants who turn out to be fraud or who sit in the same fraud network, compared with all other dealers. It is a prompt for a relationship review, not proof that a dealer did anything wrong. A dealer can sit near a fraud ring by chance, so small dealers need more evidence than large ones.')}</h1><p class="sub">${rows.length} dealers · ${p.apps.toLocaleString()} applications · portfolio fraud rate ${(p.rate * 100).toFixed(1)}%</p></div></div>
    <div class="kpis4"><div class="kpi"><div class="l">Dealers</div><div class="v">${rows.length}</div><div class="s">compared with each other</div></div>
      <div class="kpi"><div class="l">Review ${info('Score of ' + j.params.reviewAt + ' or more.')}</div><div class="v">${rv}</div><div class="s">strong concentration</div></div>
      <div class="kpi"><div class="l">Watch ${info('Score of ' + j.params.watchAt + ' to ' + (j.params.reviewAt - 1) + '.')}</div><div class="v">${wt}</div><div class="s">some concentration</div></div>
      <div class="kpi"><div class="l">Confirmed fraud</div><div class="v">${p.confirmed}</div><div class="s">across all dealers</div></div></div>
    <section class="card" style="margin-bottom:14px"><header><h2>How it did on the demo data ${info('In the demo data, five dealers were given applicants from the planted fraud rings. The signal never sees that label. This checks the mechanics only. Real dealer data will need tuning, and a ring that has no confirmed fraud yet is hard to see from the dealer side.')}</h2></header><div class="body"><p style="margin:0">Dealers that served planted rings and were flagged: <b>${ck.flaggedServingRings} of ${ck.servingRings}</b> · Other dealers flagged: <b>${ck.flaggedOthers}</b>.${ck.missed.length ? ` Not flagged: ${ck.missed.map(esc).join(', ')} (too little confirmed fraud so far to separate them from chance).` : ''} Synthetic data, so this is not a measure of real accuracy.</p></div></section>
    <div class="tablewrap"><table class="dense"><thead><tr><th scope="col"><span>Dealer</span></th><th class="r" scope="col"><span>Applications</span></th><th class="r" scope="col"><span>Confirmed fraud</span></th><th class="r" scope="col"><span>Referred at submission</span></th><th class="r" scope="col"><span>Largest linked network</span></th><th scope="col"><span>Level</span></th><th scope="col"><span>Why</span></th></tr></thead><tbody>${rows.map(d => `<tr><td><b>${esc(d.label)}</b></td><td class="r">${d.apps}</td><td class="r">${d.confirmed}<br><span class="muted">${(d.rate * 100).toFixed(1)}% vs ${(d.otherRate * 100).toFixed(1)}%</span></td><td class="r">${d.referred ?? '–'}</td><td class="r">${d.biggestNetworkShare ? d.biggestNetworkShare + ' apps' : '–'}</td><td><span class="chip ${DLEVEL[d.level][0]}">${DLEVEL[d.level][1]}</span><br><span class="muted">score ${d.score}</span></td><td>${d.signals.length ? `<ul class="why">${d.signals.map(x => `<li>${esc(x.text)} <span class="muted">(+${x.points})</span></li>`).join('')}</ul>` : '<span class="muted">Nothing unusual</span>'}</td></tr>`).join('')}</tbody></table></div>
    <p class="tbl-note">“Confirmed fraud” compares each dealer’s rate with the rate at all other dealers. “Largest linked network” counts applications from one fraud-linked group of shared phones, devices or bank accounts. Scores add up the signals shown.</p>`;
}


/* ------------------------------------------------------------------ sign-in */
async function authInit() {
  const r = await fetch('/api/auth', { headers: tokenStore.get() ? { Authorization: 'Bearer ' + tokenStore.get() } : {} }), j = await r.json();
  S.auth = { required: !!j.required, user: j.user ?? null };
  document.body.classList.toggle('signedout', S.auth.required && !S.auth.user);
}
function signoutBtn() {
  const bar = document.querySelector('.topbar');
  let b = document.querySelector('#signout');
  if (!b) { b = document.createElement('button'); b.id = 'signout'; b.type = 'button'; b.className = 'ghost sm'; bar.appendChild(b); b.onclick = async () => { try { await api('/logout', { method: 'POST', body: '{}' }); } catch { /* already signed out */ } tokenStore.set(null); S.auth.user = null; b.remove(); route(); }; }
  b.textContent = `${S.auth.user.name} · ${roleName(S.auth.user.role)} · Sign out`;
}
function loginScreen(msg = '') {
  document.querySelector('#signout')?.remove();
  main.innerHTML = `<div class="card askcard" style="max-width:380px;margin:6vh auto"><div class="body"><h1 style="font-size:20px;margin:0 0 4px">Sign in to TraceLane</h1><p class="muted" style="margin:0 0 12px">Use the account your administrator created for you.</p>
    <form id="login"><label class="fld">User<input id="lu" autocomplete="username" required maxlength="64"></label><label class="fld">Password<input id="lp" type="password" autocomplete="current-password" required></label>
    <div class="actions"><button type="submit">Sign in</button></div><p class="err" id="lerr" role="alert">${esc(msg)}</p></form></div></div>`;
  document.querySelector('#lu').focus();
  document.querySelector('#login').onsubmit = async e => {
    e.preventDefault();
    try { const r = await api('/login', { method: 'POST', body: JSON.stringify({ id: document.querySelector('#lu').value.trim(), password: document.querySelector('#lp').value }) }); tokenStore.set(r.token); route(); }
    catch (x) { document.querySelector('#lerr').textContent = x.message; document.querySelector('#lp').value = ''; }
  };
}

/* ------------------------------------------------------------------ model and controls */
async function model() {
  const m = await api('/model'), t = m.target, list = (xs, f = x => esc(x)) => `<ul class="why">${xs.map(x => `<li>${f(x)}</li>`).join('')}</ul>`;
  crumb('<b>Model and controls</b>');
  main.innerHTML = `<div class="pagehead"><div><h1>Model and controls ${info('A plain description of what TraceLane decides, from what data, what it has not proven, and which safeguards are in place. Written for a model-risk or compliance reviewer. It is generated from the same settings the scoring uses.')}</h1><p class="sub">Version ${esc(m.version)}</p></div></div>
    <section class="card"><div class="body"><p style="margin:0">${esc(m.purpose)}</p></div></section>
    <div class="dash2" style="margin-top:14px"><section class="card"><header><h2>Controls</h2></header><div class="body"><ul class="ctl">${m.controls.map(c => `<li><span class="chip ${c.ok ? 'approve' : 'refer'}">${c.ok ? 'In place' : 'Check'}</span> <b>${esc(c.name)}</b><br><span class="muted">${esc(c.status)}</span></li>`).join('')}</ul></div></section>
      <section class="card"><header><h2>Where the data lives</h2></header><div class="body"><dl class="kv"><dt>Type</dt><dd>${esc(t.kind)}</dd><dt>Host</dt><dd>${esc(t.host ?? '–')}</dd><dt>Connection</dt><dd>${t.host ? (t.encrypted ? 'Encrypted' + (t.customCa ? ' (private certificate authority)' : '') : 'Not encrypted') : '–'}</dd></dl><p class="muted" style="margin:8px 0 0">${esc(t.note)}</p></div></section></div>
    <section class="card" style="margin-top:14px"><header><h2>Loan decisions ${info('Credit policy decides approve or decline. The graph can only add a referral; it can never turn a decline into an approval.')}</h2></header><div class="body">${list(m.loan.stages)}
      <div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Graph signal</span></th><th scope="col"><span>How it scores</span></th></tr></thead><tbody>${m.loan.scoring.map(s => `<tr><td><b>${esc(s.rule)}</b></td><td>${esc(s.detail)}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted" style="margin:8px 0 0">Referral at ${m.loan.referAt}. Strong links: ${m.loan.strongLinks.join(', ')}. Weak links: ${m.loan.weakLinks.join(', ')}.</p></div></section>
    <section class="card" style="margin-top:14px"><header><h2>Typology alerts ${info('Rules for money-laundering and risk patterns. Thresholds are shown so a reviewer can see exactly what fires an alert.')}</h2></header><div class="body"><p style="margin:0 0 8px">${esc(m.aml.note)}</p>
      <div class="tablewrap flat"><table class="dense"><thead><tr><th scope="col"><span>Pattern</span></th><th scope="col"><span>What it looks for</span></th><th scope="col"><span>BNM policy document ${info('Examples in ' + m.aml.bnmDoc.name + ', issued ' + m.aml.bnmDoc.issued + '. A mapping for review, not a claim of compliance.')}</span></th></tr></thead><tbody>${m.aml.types.map(t => `<tr><td><b>${esc(t.label)}</b></td><td>${esc(t.blurb)}</td><td>${bnmHTML(t.bnm)}</td></tr>`).join('')}</tbody></table></div></div></section>
    <div class="dash2" style="margin-top:14px"><section class="card"><header><h2>Data</h2></header><div class="body"><h4 class="mini">Used</h4>${list(m.data.used)}<h4 class="mini">Not used</h4>${list(m.data.notUsed)}<p style="margin:8px 0 0">${esc(m.data.timeRule)}</p><p style="margin:8px 0 0">${esc(m.data.identityMatching)}</p></div></section>
      <section class="card"><header><h2>AI drafting</h2></header><div class="body"><p style="margin:0 0 8px">${esc(m.ai.role)}</p><p style="margin:0 0 8px"><b>${esc(m.ai.engine)}</b></p><p style="margin:0">${esc(m.ai.guard)}</p></div></section></div>
    <section class="card" style="margin-top:14px"><header><h2>What has not been proven</h2></header><div class="body">${list(m.limits)}<h4 class="mini">Not yet done for a bank deployment</h4>${list(m.notDone)}</div></section>`;
}
