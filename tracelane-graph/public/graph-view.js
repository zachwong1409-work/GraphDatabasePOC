// Dependency-free force graph. Applications are circles, identifiers are diamonds (strong) or squares (weak).
// Supports hover focus, selection with an inspector panel, expanding an application's neighbours, and weak-link filtering.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (name, attrs = {}, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.appendChild(n); return n; };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STRONG = new Set(['Phone', 'Device', 'BankAccount']), WEAK = new Set(['Address', 'Employer']);
  const KIND = { LoanApp: 'Application', BankAccount: 'Bank account' };
  const kindName = k => KIND[k] ?? k;
  const pair = (a, b) => a < b ? a + '|' + b : b + '|' + a;

  window.meterHTML = (score, at) => `<div class="meter" role="img" aria-label="Graph score ${Math.round(score)} of 100, referral threshold ${at}"><div class="meter-fill ${score >= 85 ? 'hot' : score >= at ? 'ref' : ''}" style="width:${Math.max(2, Math.min(100, score))}%"></div><div class="meter-tick" style="left:${at}%"><span>Refer at ${at}</span></div></div>`;

  // Force layout. Nodes with .pin stay where they are (used when merging in new neighbours).
  function physics(nodes, edges, iters) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    const es = edges.filter(e => byId.has(e.from) && byId.has(e.to)).map(e => [byId.get(e.from), byId.get(e.to)]);
    for (let it = 0; it < iters; it++) {
      const cool = 1 - it / (iters + 20);
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j]; let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 0.01;
        if (d2 > 90000) continue; const f = 2600 / d2, d = Math.sqrt(d2); dx /= d; dy /= d;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const [a, b] of es) { const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) + 0.01, f = (d - 62) * 0.03; a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f; }
      for (const n of nodes) {
        if (n.pin) { n.vx = n.vy = 0; continue; }
        n.vx -= n.x * 0.004; n.vy -= n.y * 0.004;
        n.x += Math.max(-12, Math.min(12, n.vx)) * cool; n.y += Math.max(-12, Math.min(12, n.vy)) * cool; n.vx *= 0.6; n.vy *= 0.6;
      }
    }
  }
  function initialLayout(nodes, edges, focusId) {
    const adj = new Map(nodes.map(n => [n.id, []])), ids = new Set(adj.keys());
    for (const e of edges) if (ids.has(e.from) && ids.has(e.to)) { adj.get(e.from).push(e.to); adj.get(e.to).push(e.from); }
    const depth = new Map([[focusId, 0]]); const q = [focusId];
    while (q.length) { const c = q.shift(); for (const o of adj.get(c) ?? []) if (!depth.has(o)) { depth.set(o, depth.get(c) + 1); q.push(o); } }
    const rings = new Map();
    nodes.forEach(n => { const d = depth.get(n.id) ?? 6; n.d = d; const k = rings.get(d) ?? 0; rings.set(d, k + 1); n.i = k; });
    nodes.forEach(n => { const cnt = rings.get(n.d), a = (n.i / cnt) * 6.283 + n.d, r = n.d * 90; n.x = Math.cos(a) * r; n.y = Math.sin(a) * r; n.vx = 0; n.vy = 0; });
    physics(nodes, edges, 320);
  }

  window.renderGraph = function (host, graph, { focusId, path, reviewAt = 55, onPick, inspector, fetchGraph } = {}) {
    host.innerHTML = ''; host.classList.add('gv');
    const nodes = graph.nodes.slice(0, 220).map(n => ({ ...n })), edges = graph.edges.slice();
    initialLayout(nodes, edges, focusId);
    const hiNodes = new Set(path ? path.nodes.map(n => n.id) : []), hiEdges = new Set();
    if (path) for (const r of path.rels) { hiEdges.add(pair(r.from, r.via)); hiEdges.add(pair(r.to, r.via)); }
    const byId = new Map(), adj = new Map();
    const svg = el('svg', { role: 'img', 'aria-label': 'Relationship graph. Select a node to inspect it.' }, host);
    const gE = el('g', {}, svg), gN = el('g', {}, svg);
    let box = { x: -300, y: -200, w: 600, h: 400 }, lines = [], selected = null;
    const setBox = () => svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.w} ${box.h}`);
    const fit = () => {
      const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
      const b = { x: Math.min(...xs) - 50, y: Math.min(...ys) - 50, w: Math.max(...xs) - Math.min(...xs) + 100, h: Math.max(...ys) - Math.min(...ys) + 100 };
      const r = svg.getBoundingClientRect(), W = r.width || 800, H = r.height || 520, k = Math.max(b.w / W, b.h / H), w = W * k, h = H * k;
      box = { x: b.x - (w - b.w) / 2, y: b.y - (h - b.h) / 2, w, h }; setBox();
    };
    const zoom = k => { const cx = box.x + box.w / 2, cy = box.y + box.h / 2; box = { x: cx - box.w * k / 2, y: cy - box.h * k / 2, w: box.w * k, h: box.h * k }; setBox(); };
    const centreOn = n => { box.x = n.x - box.w / 2; box.y = n.y - box.h / 2; setBox(); };
    const draw = () => { for (const [l, a, b] of lines) { l.setAttribute('x1', a.x); l.setAttribute('y1', a.y); l.setAttribute('x2', b.x); l.setAttribute('y2', b.y); } for (const n of nodes) n.g.setAttribute('transform', `translate(${n.x} ${n.y})`); };

    const tip = document.createElement('div'); tip.className = 'tip';
    const hudtag = document.createElement('div'); hudtag.className = 'hudtag';
    const isWeak = n => WEAK.has(n.kind);
    const label = n => n.kind === 'LoanApp' ? n.label.split(' · ')[0] : n.label;

    function emphasise(n) {
      const keep = n ? new Set([n.id, ...(adj.get(n.id) ?? [])]) : null;
      for (const m of nodes) m.g.classList.toggle('dim', !!keep && !keep.has(m.id));
      for (const [l, a, b] of lines) l.classList.toggle('dim', !!n && a !== n && b !== n);
    }
    function build() {
      gE.innerHTML = ''; gN.innerHTML = ''; lines = []; byId.clear(); adj.clear();
      nodes.forEach(n => { byId.set(n.id, n); adj.set(n.id, []); });
      for (const e of edges) {
        const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) continue;
        adj.get(a.id).push(b.id); adj.get(b.id).push(a.id);
        const hi = hiEdges.has(pair(e.from, e.to)), weak = isWeak(a) || isWeak(b) || e.type === 'LIVES_AT' || e.type === 'WORKS_AT';
        lines.push([el('line', { class: 'e' + (hi ? ' hi' : '') + (weak ? ' weak' : '') }, gE), a, b]);
      }
      for (const n of nodes) {
        const g = el('g', { class: 'n' + (isWeak(n) ? ' weak' : ''), tabindex: 0, style: 'cursor:pointer', role: 'button', 'aria-label': `${kindName(n.kind)} ${n.label}` }, gN); n.g = g;
        const focus = n.id === focusId, onPath = hiNodes.has(n.id);
        if (n.kind === 'LoanApp') {
          const flagged = (n.score ?? 0) >= reviewAt;
          if (focus) { el('circle', { r: 12, class: 'pulse' }, g); el('circle', { r: 19, class: 'ring-focus' }, g); }
          el('circle', { r: 17, class: 'ring-sel' }, g);
          el('circle', { r: focus ? 12 : 9, class: 'n-app' + (n.fraud ? ' fraud' : flagged ? ' ref' : '') }, g);
          if (n.fraud || flagged) { const t = el('text', { class: 'glyph', y: 4 }, g); t.textContent = n.fraud ? '×' : '!'; }
          if (focus || onPath || n === selected) { const t = el('text', { class: 'lbl', y: 28 }, g); t.textContent = label(n); }
        } else {
          const strong = STRONG.has(n.kind);
          el('rect', { x: -12, y: -12, width: 24, height: 24, class: 'ring-sel', rx: 4 }, g);
          el('rect', { x: -6, y: -6, width: 12, height: 12, rx: 2, class: 'n-id' + (strong ? '' : ' weakid'), transform: strong ? 'rotate(45)' : '' }, g);
          if (onPath && strong) { const t = el('text', { class: 'lbl id', y: -13 }, g); t.textContent = n.label; }
        }
        g.addEventListener('mouseenter', () => { emphasise(n); if (!inspector) showTip(n); });
        g.addEventListener('mouseleave', () => { emphasise(null); tip.style.display = 'none'; });
        g.addEventListener('focus', () => emphasise(n)); g.addEventListener('blur', () => emphasise(null));
        g.addEventListener('click', () => { if (n.moved) { n.moved = false; return; } activate(n); });
        g.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(n); } });
        g.addEventListener('pointerdown', ev => {
          ev.stopPropagation(); g.setPointerCapture(ev.pointerId); let dist = 0; n.moved = false;
          const move = m => { const r = svg.getBoundingClientRect(), s = box.w / r.width; dist += Math.abs(m.movementX) + Math.abs(m.movementY); if (dist > 4) { n.moved = true; n.x += m.movementX * s; n.y += m.movementY * s; draw(); } };
          const up = () => { g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); };
          g.addEventListener('pointermove', move); g.addEventListener('pointerup', up);
        });
      }
      if (selected) selected.g.classList.add('sel');
      hudtag.innerHTML = `<i></i>Live scan<br>${nodes.length} nodes · ${lines.length} links`;
      draw();
    }
    function showTip(n) { tip.style.display = 'block'; tip.innerHTML = '<b></b><br><span class="muted"></span>'; tip.firstChild.textContent = n.label; tip.lastChild.textContent = kindName(n.kind) + (n.fraud ? ' · confirmed fraud' : n.kind === 'LoanApp' && (n.score ?? 0) >= reviewAt ? ' · referred by graph' : ''); }

    function activate(n) {
      if (!inspector) { if (n.kind === 'LoanApp' && onPick) onPick(n); else showTip(n); return; }
      select(n);
    }
    function select(n) {
      selected?.g.classList.remove('sel'); selected = n; n.g.classList.add("sel"); inspect(n);
    }
    function statusChips(n) {
      if (n.kind !== 'LoanApp') return '';
      const flagged = (n.score ?? 0) >= reviewAt;
      return `<div class="chips">${n.fraud ? '<span class="chip fraud"><b>×</b>Confirmed fraud</span>' : ''}${flagged ? '<span class="chip refer"><b>!</b>Referred by graph</span>' : n.fraud ? '' : '<span class="chip decline">Below referral line</span>'}</div>`;
    }
    function inspect(n) {
      if (!inspector) return;
      const nb = (adj.get(n.id) ?? []).map(id => byId.get(id)).filter(Boolean);
      const isApp = n.kind === 'LoanApp';
      const rows = nb.map(m => `<li><button type="button" data-sel="${esc(m.id)}"><span>${esc(label(m))}</span><span class="muted">${m.kind === 'LoanApp' ? (m.fraud ? 'confirmed fraud' : Math.round(m.score ?? 0) >= reviewAt ? 'referred ' + Math.round(m.score) : 'score ' + Math.round(m.score ?? 0)) : esc(kindName(m.kind))}</span></button></li>`).join('');
      inspector.innerHTML = `<div><div class="kind">${esc(kindName(n.kind))}</div><h3>${esc(n.label)}</h3></div>
        ${statusChips(n)}
        ${isApp && n.score != null ? meterHTML(n.score, reviewAt) : ''}
        ${!isApp ? `<p class="hint">${WEAK.has(n.kind) ? 'Weak link. Lowers the score.' : 'Strong link. Real evidence.'}</p>` : ''}
        <div class="acts">${isApp ? `<a class="btn sm" href="#/app/${esc(n.id)}">Open investigation</a>` : ''}${isApp && fetchGraph && !n.expanded ? '<button class="ghost sm" type="button" data-expand>Expand neighbours</button>' : ''}<button class="ghost sm" type="button" data-centre>Centre</button></div>
        <h4>${isApp ? 'Connected identifiers' : 'Applications using it'} (${nb.length})</h4>
        <ul>${rows || '<li class="hint" style="padding:8px 4px">Nothing connected in the current view.</li>'}</ul>
        <p class="hint">Drag to move</p>`;
      inspector.querySelectorAll('[data-sel]').forEach(b => b.onclick = () => { const m = byId.get(b.dataset.sel); if (m) { select(m); centreOn(m); } });
      inspector.querySelector('[data-centre]').onclick = () => centreOn(n);
      const ex = inspector.querySelector('[data-expand]');
      if (ex) ex.onclick = async () => {
        ex.disabled = true; ex.textContent = 'Expanding…';
        try { const added = merge(await fetchGraph(n.id), n); n.expanded = true; inspect(n); const h = inspector.querySelector('.hint:last-child'); if (h) h.textContent = added ? `Added ${added} nodes around ${label(n)}.` : 'Nothing further to show for this application.'; }
        catch (e) { ex.disabled = false; ex.textContent = 'Expand failed, retry'; }
      };
    }
    function merge(g, anchor) {
      const fresh = g.nodes.filter(m => !byId.has(m.id)).slice(0, 120).map(m => ({ ...m, x: anchor.x + (Math.random() - .5) * 90, y: anchor.y + (Math.random() - .5) * 90, vx: 0, vy: 0 }));
      const have = new Set(edges.map(e => e.from + '>' + e.to + ':' + e.type)), ids = new Set([...byId.keys(), ...fresh.map(m => m.id)]);
      const newEdges = g.edges.filter(e => ids.has(e.from) && ids.has(e.to) && !have.has(e.from + '>' + e.to + ':' + e.type));
      nodes.forEach(m => { m.pin = true; }); nodes.push(...fresh); edges.push(...newEdges);
      physics(nodes, edges, 200);
      nodes.forEach(m => { m.pin = false; });
      build(); return fresh.length;
    }

    svg.addEventListener('pointerdown', ev => {
      svg.setPointerCapture(ev.pointerId);
      const move = m => { const r = svg.getBoundingClientRect(), s = box.w / r.width; box.x -= m.movementX * s; box.y -= m.movementY * s; setBox(); };
      const up = () => { svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); };
      svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up);
    });
    const tools = document.createElement('div'); tools.className = 'gvtools';
    tools.innerHTML = '<button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button><button type="button" data-z="fit" aria-label="Fit to view" style="width:auto;padding:0 10px;font-size:13px">Fit</button><label class="tog"><input type="checkbox" checked> Address &amp; employer links</label>';
    tools.querySelector('[data-z=in]').onclick = () => zoom(.8); tools.querySelector('[data-z=out]').onclick = () => zoom(1.25); tools.querySelector('[data-z=fit]').onclick = fit;
    tools.querySelector('input').onchange = e => host.classList.toggle('hide-weak', !e.target.checked);
    const legend = document.createElement('div'); legend.className = 'legendbox';
    legend.innerHTML = '<span><i style="background:var(--fraud);border-radius:50%"></i>Confirmed fraud ×</span><span><i style="background:var(--refer-fill);border-radius:50%"></i>Referred by graph !</span><span><i style="background:var(--node-app);border-radius:50%"></i>Application</span><span><i style="background:var(--accent);transform:rotate(45deg) scale(.8)"></i>Phone / device / bank</span><span><i style="border:1.5px solid var(--edge)"></i>Address / employer (weak)</span><span><i style="background:var(--fraud);height:3px;vertical-align:3px"></i>Route to fraud</span>';
    host.append(tools, legend, tip, hudtag);
    build(); fit();
    const start = byId.get(focusId) ?? nodes[0];
    if (start && inspector) select(start);
    return { fit, select: id => { const n = byId.get(id); if (n) select(n); } };
  };
})();
