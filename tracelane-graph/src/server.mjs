import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './gen.mjs';
import { MemoryGraph } from './memory.mjs';
import { Neo4jGraph, describeTarget } from './neo4j.mjs';
import { resolveMode, placeName } from './mode.mjs';
import { aiFromEnv } from './ai/provider.mjs';
import { caseFacts, narrate as narrateAml, triage as triageAml, ask as askGraph } from './aml/ai.mjs';
import { Auth } from './auth.mjs';
import { describeModel } from './model.mjs';
import { SqlBaseline, SQL_TEXT } from './sqlbaseline.mjs';
import { assess, runAnalysis, sweep } from './analysis.mjs';
import { REVIEW_AT, HUB_LIMIT, policy } from './decision.mjs';
import { CaseLog } from './cases.mjs';
import { addNoise } from './noise.mjs';
import { resolveDataset, mkEntity } from './resolve.mjs';
import { factsFor, narrate } from './narrative.mjs';
import { analyseDealers } from './dealers.mjs';
import { generateMule, analyseMule, mulefacts, narrateMule } from './mule.mjs';
import * as Q from './cypher.mjs';
import { generate as generateAml } from './aml/gen.mjs';
import { MemoryGraph as AmlGraph } from './aml/memory.mjs';
import { P as AML_P, DAY as AML_DAY, TYPOLOGIES as AML_TYPES, alertId as amlAlertId, runDetection as runAml } from './aml/detect.mjs';
import * as AQ from './aml/cypher.mjs';
import { BNM_MAP, BNM_DOC } from './aml/bnm.mjs';
import { buildKeys, groupKeys, C as CONS } from './aml/consolidate.mjs';
import { AmlAura } from './aml/aura.mjs';
import { AuraEngine } from './aml/aura-engine.mjs';
import { loadCalendar, addWorkingDays, clockState, DEMO_REVIEW_DAYS } from './clocks.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cachePath = join(root, 'data', 'analysis.json');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

// Review-deadline policy (working days the Compliance Officer may take over an internal STR, BNM para 22.2.2). Set by the bank.
// Only demo mode falls back to a labelled default. With sign-in required and no setting, there is no policy and nothing is assumed.
function envDays(v, required) {
  if (v != null && v !== '') { const n = +v; if (!Number.isInteger(n) || n < 1 || n > 30) throw new Error('TRACELANE_REVIEW_DAYS must be a whole number from 1 to 30'); return { days: n, source: 'bank setting' }; }
  return required ? { days: null, source: 'none' } : { days: DEMO_REVIEW_DAYS, source: 'demo default' };
}
export async function createApp({ forceMemory = false, quiet = false, messy = true, casesPath = join(root, 'data', 'cases.jsonl'), auth = Auth.fromEnv(process.env, join(root, 'data', 'users.json')),
  clock = Date.now, calendar = loadCalendar(process.env.TRACELANE_HOLIDAYS_FILE), reviewDays = envDays(process.env.TRACELANE_REVIEW_DAYS, auth.required),
  // Where the AML pages read from: 'memory' (default) or 'neo4j' (read-only Cypher against the AML data loaded by scripts/aml-large.mjs).
  // Aura mode never falls back to memory: if Aura is unreachable or holds a different dataset, the AML pages report that.
  amlEngine = null, amlScale = null, aiProvider = undefined, amlClient = null } = {}) {
  // The portfolio is written the way a real lender's data is (mixed formats, abbreviations, typos); entity resolution
  // cleans it before it reaches the graph and the SQL baseline.
  const generated = generate(), { ds, report: resolution, resolve } = resolveDataset(messy ? addNoise(generated) : generated);
  const byId = new Map(ds.apps.map(a => [a.id, a]));
  const sql = new SqlBaseline().load(ds);
  // forceMemory is for tests and ignores the environment; otherwise TRACELANE_GRAPH decides (see mode.mjs)
  const mode = forceMemory ? { requested: 'memory', graph: 'memory', aml: 'memory', cfg: null } : resolveMode(process.env);
  const cfg = mode.cfg;
  amlEngine ??= mode.aml; amlScale ??= amlEngine === 'neo4j' ? (+process.env.TRACELANE_AML_SCALE || 20) : 1;
  const target = describeTarget(cfg);
  const cases = new CaseLog(casesPath, clock);
  const muleData = generateMule(ds.asOf), mule = analyseMule(muleData), netById = new Map(mule.nets.map(n => [n.id, n]));
  // Typology alerts (structuring, circular flow, layering, mule account, sanctions exposure, hidden ownership, shared identifier ring),
  // ported from the earlier aml-graph build. Runs on the in-memory engine, computed on first use and cached per replay date.
  // Alert status and decisions live in the case log, not here.
  const AML_DAYS = [0, 30, 60, 90]; let amlDs, amlChecked; const amlRuns = new Map();
  const unavailable = msg => Object.assign(new Error(msg), { code: 503 });
  async function amlClientReady() {
    if (amlChecked) return amlChecked;
    const client = amlClient ?? (graph ? new AmlAura(graph) : null);
    if (!client) throw unavailable(state.error ?? 'AML data is set to read from Neo4j, but there is no Neo4j connection');
    let v; try { v = await client.verifyDataset(amlDs); } catch (e) { throw unavailable('Could not read the AML data from Neo4j: ' + e.message); }
    if (!v.ok) throw unavailable(`The AML data in Neo4j does not match this app's dataset (scale ${amlScale}): found ${v.found.customers} customers, ${v.found.accounts} accounts and ${v.found.transfers} transfers, expected ${v.expected.customers}, ${v.expected.accounts} and ${v.expected.transfers}. Reload it with scripts/aml-large.mjs --scale ${amlScale} --load --yes, or set TRACELANE_AML_SCALE.`);
    return (amlChecked = client);
  }
  async function amlRun(days) {
    if (!AML_DAYS.includes(days)) throw Object.assign(new Error('Replay date must be one of ' + AML_DAYS.join(', ') + ' days back'), { code: 400 });
    amlDs ??= generateAml(11, { scale: amlScale });
    if (!amlRuns.has(days)) {
      const t0 = performance.now();
      const g = amlEngine === 'neo4j' ? new AuraEngine(await amlClientReady()) : await new AmlGraph().load(amlDs);
      const alerts = await runAml(g, amlDs.asOf - days * AML_DAY);
      amlRuns.set(days, { g, alerts, days, ms: Math.round(performance.now() - t0) });
    }
    return amlRuns.get(days);
  }
  // what the generator planted against what was found: misses and false alarms stay visible
  function amlScore(run) {
    const found = new Set(run.alerts.map(a => a.id)), idOf = t => amlAlertId(t.typology, t.key), truth = amlDs.truth, planted = truth.filter(t => !t.decoy), decoys = truth.filter(t => t.decoy), known = new Set(truth.map(idOf));
    return { planted: planted.length, found: planted.filter(t => found.has(idOf(t))).length, missed: planted.filter(t => !found.has(idOf(t))).map(t => ({ typology: t.typology, note: t.note })),
      decoys: decoys.length, decoysFlagged: decoys.filter(t => found.has(idOf(t))).map(t => ({ typology: t.typology, note: t.note })), unexplained: [...found].filter(id => !known.has(id)) };
  }
  // Reports due: every internal STR with a running or finished clock, across typology alerts and mule networks.
  const review = typeof reviewDays === 'number' ? { days: reviewDays, source: 'bank setting' } : reviewDays;
  // the clock that applies to one review state, or null when no report is in progress
  function clockFor(s) {
    if (!['escalated', 'suspicion', 'filed', 'no_grounds'].includes(s.status)) return null;
    const t = clock(), ms = x => x ? Date.parse(x) : null, raised = ms(s.raisedAt), est = ms(s.suspicionAt);
    const reviewDue = raised != null && review.days != null ? addWorkingDays(raised, review.days, calendar) : null, submitDue = est != null ? addWorkingDays(est, 1, calendar) : null;
    let name, started, due, state, doneAt = null;
    if (s.status === 'escalated') { name = 'review'; started = raised; due = reviewDue; state = clockState(due, t); }
    else if (s.status === 'suspicion') { name = 'submit'; started = est; due = submitDue; state = clockState(due, t); }
    else if (s.status === 'filed') { name = 'submit'; started = est; due = submitDue; doneAt = ms(s.filedAt); state = est == null ? 'no_clock' : clockState(due, t, doneAt); }
    else { name = 'review'; started = raised; due = reviewDue; doneAt = ms(s.closedAt); state = clockState(due, t, doneAt); }
    const iso = x => x == null ? null : new Date(x).toISOString();
    return { clock: name, startedAt: iso(started), dueAt: iso(due), doneAt: iso(doneAt), state, reviewDays: review.days, reviewSource: review.source, calendarLoaded: calendar.loaded };
  }
  async function reportsDue() {
    const t = clock(), titles = new Map();
    const amlCases = cases.amlSummary(), muleCases = cases.muleSummary();
    if (Object.keys(amlCases).length) for (const a of (await (await amlRun(0)).g.listAlerts())) titles.set(a.id, AML_TYPES[a.typology]?.title ?? a.typology);
    const rows = [];
    const add = (kind, id, s, caseTitle) => {
      const c = clockFor(s); if (!c) return;
      rows.push({ kind, id, title: kind === 'case' ? caseTitle : kind === 'aml' ? titles.get(id) ?? 'Typology alert' : 'Mule network', status: s.status, ...c,
        owner: s.status === 'suspicion' ? s.suspicionBy?.name : s.status === 'filed' ? s.filedBy?.name : s.status === 'no_grounds' ? s.closedBy?.name : null, reference: s.reference || null });
    };
    for (const [id, s] of Object.entries(amlCases)) add('aml', id, s);
    for (const [id, s] of Object.entries(muleCases)) add('mule', id, s);
    const acted = new Map(cases.actedCases().map(a => [a.id, a.members.size]));
    for (const [id, s] of Object.entries(cases.caseSummary())) add('case', id, s, `Case of ${acted.get(id) ?? '?'} alerts`);
    const open = rows.filter(r => r.status === 'escalated' || r.status === 'suspicion'), order = { overdue: 0, due_today: 1, on_track: 2, no_policy: 3 };
    rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));
    return { now: new Date(t).toISOString(), policy: { reviewDays: review.days, source: review.source }, calendar: { loaded: calendar.loaded, note: calendar.note, weekend: calendar.weekend },
      tiles: { overdue: open.filter(r => r.state === 'overdue').length, dueToday: open.filter(r => r.state === 'due_today').length, waitingReview: open.filter(r => r.status === 'escalated').length, submittedLate: rows.filter(r => r.status === 'filed' && r.state === 'late').length },
      rows, chain: cases.verify() };
  }
  // Alert cases: alerts grouped by shared customers, accounts, phones and devices. Computed on request; a case keeps the identity of
  // any reviewed case whose members it overlaps, and keeps its review state.
  async function amlCases(run) {
    const splits = cases.caseSplits(), acted = cases.actedCases(), asOf = amlDs.asOf - run.days * AML_DAY, alerts = run.g.rawAlerts();
    run.keys ??= amlEngine === 'neo4j' ? await run.g.buildKeys(alerts, asOf) : buildKeys(alerts, run.g.consolidationContext(asOf));
    const out = groupKeys(alerts, run.keys, { splits });
    for (const c of out.cases) {
      const hit = acted.filter(a => c.alerts.some(x => a.members.has(x))).sort((a, b) => a.seq - b.seq);
      if (hit.length) { c.id = hit[0].id; c.newSince = c.alerts.filter(x => !hit[0].members.has(x)); c.alsoReviewed = hit.slice(1).map(h => h.id); } else { c.newSince = []; c.alsoReviewed = []; }
      c.state = cases.caseState(c.id); c.clock = clockFor(c.state);
    }
    return out;
  }
  // The model behind the AI features (TRACELANE_AI = off | openai | bedrock; see ai/provider.mjs). Null means fixed templates only.
  // Output is used only if every number and identifier in it is in the facts; otherwise the template is used and says so.
  const ai = aiProvider !== undefined ? aiProvider : forceMemory ? null : aiFromEnv(process.env, { authRequired: auth.required });
  const llm = ai ? (prompt, o) => ai.generate(prompt, o) : null;
  const needUser = req => { const u = auth.userOf(req); if (!u) throw Object.assign(new Error('Choose who you are acting as'), { code: 401 }); return u; };
  const aiInfo = ai ? { provider: ai.name, model: ai.model, host: ai.host } : null;
  const state = { engine: cfg ? 'neo4j' : 'memory', place: placeName(cfg ? 'neo4j' : 'memory', target).place, ready: false, job: { state: 'idle', message: '' }, analysis: null, error: null, liveIds: new Set() };
  let graph;
  const log = (...a) => { if (!quiet) console.log(...a); };

  async function readCache() { try { return JSON.parse(await readFile(cachePath, 'utf8')); } catch { return null; } }
  async function analyse() {
    state.job = { state: 'running', message: 'Scoring connected applications…' };
    const out = await runAnalysis(graph, ds, { onProgress: (n, total) => { state.job.message = `Scoring connected applications ${n}/${total}`; } });
    state.analysis = { backtest: out.backtest, rings: out.rings, generatedAt: new Date().toISOString() };
    state.sweep = null; state.dealers = null;
    if (state.engine === 'neo4j') { await mkdir(join(root, 'data'), { recursive: true }); await writeFile(cachePath, JSON.stringify(state.analysis)); }
    state.job = { state: 'done', message: 'Ready' };
  }
  async function fullLoad() {
    try {
      state.job = { state: 'running', message: 'Starting…' };
      await graph.load(ds, m => { state.job.message = m; });
      await analyse();
      state.ready = true;
    } catch (e) { state.job = { state: 'error', message: e.message }; log('Load failed:', e); }
  }

  if (cfg) {
    try {
      graph = await Neo4jGraph.connect(cfg);
      log('Connected to Neo4j at', new URL(cfg.uri).hostname);
      if (await graph.ready()) {
        state.ready = true; state.analysis = await readCache();
        if (!state.analysis) analyse().catch(e => { state.job = { state: 'error', message: e.message }; });
      }
    } catch (e) { state.error = 'Could not connect to Neo4j: ' + e.message; log(state.error); graph = null; }
  } else {
    graph = new MemoryGraph(); await graph.load(ds); await analyse(); state.ready = true;
  }

  const now = () => new Date().toISOString();
  // Browser protections on every response: no inline script, no framing, no sniffing, no referrer leakage.
  const SEC = { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin' };
  const json = (res, code, body) => { res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const body = req => new Promise((ok, no) => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) no(new Error('Request too large')); }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { no(new Error('Invalid JSON')); } }); });
  const needGraph = () => { if (!graph) throw Object.assign(new Error(state.error ?? 'Graph engine unavailable'), { code: 503 }); if (!state.ready) throw Object.assign(new Error('The graph is empty. Load the demo data first.'), { code: 409 }); };

  const view = (a, r) => ({
    score: r.graph.score, parts: r.graph.parts, rules: r.rules, decision: r.decision, story: r.story, asOf: r.asOf,
    nearestFraudHops: r.nearestFraudHops, cluster: { size: r.signals.cluster.size, confirmedOthers: r.signals.cluster.confirmed, denseEntities: r.signals.dense.entities },
    fraudPaths: r.signals.fraud.slice(0, 5).map(f => ({ id: f.id, name: f.name, hops: f.hops, weak: f.weak, path: f.path })),
    shared: r.signals.own.map(o => ({ rel: o.rel, entity: o.entity, label: o.label, others: o.others, sample: o.sample }))
  });
  const asOfFor = (a, mode) => mode === 'submission' || a.live ? a.submittedAt : ds.asOf;

  async function applicationDetail(id) {
    const a = await graph.getApp(id); if (!a) return null;
    const [today, then] = await Promise.all([assess(graph, a, asOfFor(a, 'today')), assess(graph, a, a.submittedAt)]);
    const { phone, device, bank, address, employer, dealer, ...rest } = a;
    return { app: { ...rest, entities: { phone, device, bank, address, employer, dealer } }, today: view(a, today), atSubmission: view(a, then) };
  }

  async function compare(id, mode) {
    const a = await graph.getApp(id); if (!a) return null;
    const asOf = asOfFor(a, mode);
    const t0 = performance.now(); const paths = await graph.fraudPaths(id, asOf); const neoMs = performance.now() - t0;
    const s = sql.fraudWithin(id, asOf);
    const neo = paths.map(p => ({ id: p.id, hops: p.hops })).sort((x, y) => x.hops - y.hops || x.id.localeCompare(y.id));
    const key = l => l.map(x => x.id + ':' + x.hops).join(',');
    return { asOf, same: key(neo) === key(s.found), neo4j: { ms: neoMs, found: neo, engine: graph.kind, query: Q.FRAUD_PATHS, lines: Q.FRAUD_PATHS.split('\n').length },
      sql: { ms: s.ms, found: s.found, query: SQL_TEXT, lines: SQL_TEXT.split('\n').length } };
  }

  function liveApp(b) {
    const num = (v, d) => Number.isFinite(+v) && v !== '' && v !== null ? +v : d;
    const tag = Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1296).toString(36).toUpperCase();
    const id = 'LIVE-' + tag;
    const val = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : fallback);
    const matches = [];
    // anything the user typed is matched against every identifier already known; blanks become new unshared identifiers
    const ent = (field, v, fresh) => {
      const raw = val(v, null); if (raw === null) return fresh;
      const r = resolve(field, raw);
      matches.push({ field, raw, label: r.entity.label, method: r.method, confidence: r.confidence, matched: r.matched });
      return r.entity;
    };
    const price = num(b.price, 80000), down = num(b.down, 16000);
    const p = '019' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
    const app = { id, name: val(b.name, 'New Applicant').slice(0, 40), income: num(b.income, 6000), commitments: num(b.commitments, 500), price, down, amount: price - down,
      term: num(b.term, 60), submittedAt: now(), fraud: false, fraudConfirmedAt: null,
      phone: ent('phone', b.phone, mkEntity('phone', p)), device: ent('device', b.device, mkEntity('device', 'DV-LIVE' + tag)), bank: ent('bank', b.bank, mkEntity('bank', 'MYLIVE' + tag)),
      address: ent('address', b.address, mkEntity('address', 'Unlisted address ' + tag)), employer: ent('employer', b.employer, mkEntity('employer', 'Self-declared employer ' + tag)), dealer: ds.dealers[0] };
    return { app, matches };
  }

  const routes = {
    'GET /api/status': async () => ({ ai: aiInfo, engine: state.engine, mode: { requested: mode.requested, graph: mode.graph, aml: amlEngine, place: placeName(state.engine, target).place, short: placeName(state.engine, target).short }, ready: state.ready, error: state.error, job: state.job, analysis: state.analysis,
      counts: state.ready ? await graph.counts() : null, asOf: ds.asOf, reviewAt: REVIEW_AT, hubLimit: HUB_LIMIT, policy, showcase: ds.showcase,
      database: cfg ? new URL(cfg.uri).hostname : null, target: target, employers: ds.dealers.map(d => ({ id: d.id, label: d.label })) }),
    'POST /api/admin/load': async () => {
      if (!graph) throw Object.assign(new Error(state.error ?? 'No graph engine'), { code: 503 });
      if (state.job.state === 'running') return state.job;
      fullLoad(); return { started: true };
    },
    'GET /api/overview': async () => {
      needGraph(); const ov = await graph.overview(); const detail = new Map((state.analysis?.rings ?? []).map(r => [r.id, r]));
      return { ...ov, backtest: state.analysis?.backtest ?? null, rings: ov.rings.map(r => { const { members, ...d } = detail.get(r.id) ?? {}; return { ...r, ...d }; }) };
    },
    'GET /api/report/sweep': async () => {
      needGraph(); state.sweep ??= sweep(ds, await graph.pitScores());
      return { ...state.sweep, generatedAt: state.analysis?.generatedAt ?? null, apps: ds.apps.length, asOf: ds.asOf };
    },
    'GET /api/dealers': async () => { needGraph(); state.dealers ??= analyseDealers(ds, new Map((await graph.pitScores()).map(r => [r.id, r.pit])), REVIEW_AT); return { ...state.dealers, asOf: ds.asOf }; },
    'GET /api/model': async () => describeModel({ ai: aiInfo, mode: { graph: mode.graph, aml: amlEngine }, target: target, auth, llm, messy, chain: cases.verify() }),
    'GET /api/aml': async (req, url) => {
      const run = await amlRun(+url.searchParams.get('days') || 0), states = cases.amlSummary();
      return { engine: amlEngine, source: placeName(amlEngine, target), days: run.days, ms: run.ms, asOf: amlDs.asOf - run.days * AML_DAY, replayDays: AML_DAYS, params: AML_P, chain: cases.verify(),
        types: Object.entries(AML_TYPES).map(([id, t]) => ({ id, ...t, bnm: BNM_MAP[id] })), bnmDoc: BNM_DOC, stats: { customers: amlDs.customers.length, accounts: amlDs.accounts.length, transfers: amlDs.transfers.length },
        alerts: (await run.g.listAlerts()).map(a => ({ ...a, status: states[a.id]?.status ?? 'open' })), score: amlScore(run) };
    },
    'GET /api/reports-due': async () => reportsDue(),
    'GET /api/aml/cases': async (req, url) => {
      const run = await amlRun(+url.searchParams.get('days') || 0), out = await amlCases(run), states = cases.amlSummary();
      return { engine: amlEngine, source: placeName(amlEngine, target), days: run.days, asOf: amlDs.asOf - run.days * AML_DAY, alerts: run.alerts.length, cases: out.cases.map(c => ({ ...c, status: c.state.status })), standalone: out.standalone, hubs: out.hubs, params: out.params, chain: cases.verify(),
        splits: [...cases.caseSplits()], states: Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.status])) };
    },
    'GET /api/mule': async () => ({ stats: mule.stats, params: mule.params, asOf: muleData.asOf, states: cases.muleSummary(), chain: cases.verify(),
      nets: mule.nets.map(n => ({ id: n.id, size: n.size, maxScore: n.maxScore, inboundTotal: n.inboundTotal, outboundTotal: n.outboundTotal, inboundSources: n.inboundSources, outboundDestinations: n.outboundDestinations, retainedPct: n.retainedPct, firstAt: n.firstAt, lastAt: n.lastAt, spanDays: n.spanDays, signals: [...new Set(n.accounts.flatMap(a => a.signals.filter(x => x.points > 0).map(x => x.key)))] })) }),
    'GET /api/identity': async () => ({ stats: resolution.stats, total: resolution.clusters.length, clusters: resolution.clusters.slice(0, 400), flagged: cases.flaggedClusters(), messy }),
    'POST /api/identity/flag': async req => { const b = await body(req); if (!resolution.clusters.some(c => c.id === b.clusterId)) throw Object.assign(new Error('Unknown match'), { code: 400 }); cases.flag(b.clusterId, auth.userOf(req), b.reason); return { flagged: cases.flaggedClusters() }; },
    'GET /api/applications': async (req, url) => {
      needGraph(); const q = url.searchParams;
      return graph.list({ filter: q.get('filter') ?? 'flagged', q: q.get('q') ?? '', ring: q.get('ring'), limit: Math.min(100, +q.get('limit') || 50), offset: +q.get('offset') || 0 });
    },
    'POST /api/live': async req => {
      needGraph(); const { app: a, matches } = liveApp(await body(req));
      await graph.addLive(a); sql.add(a); state.liveIds.add(a.id);
      return { ...(await applicationDetail(a.id)), resolution: matches };
    },
    'POST /api/live/reset': async () => { needGraph(); await graph.resetLive(); sql.removeLive([...state.liveIds]); state.liveIds.clear(); return { ok: true }; }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const key = req.method + ' ' + url.pathname;
      if (url.pathname.startsWith('/api/')) {
        if (key === 'GET /api/auth') return json(res, 200, { required: auth.required, user: auth.userOf(req) });
        if (key === 'POST /api/login') { if (!auth.required) return json(res, 400, { error: 'Sign-in is not enabled' }); const b = await body(req); return json(res, 200, auth.login(b.id, b.password)); }
        if (key === 'POST /api/logout') { auth.logout(auth.tokenOf(req)); return json(res, 200, { ok: true }); }
        if (auth.required && !auth.userOf(req)) return json(res, 401, { error: 'Sign in to continue' });
        // Suspicious-transaction material is confidential (BNM paras 22.2.9 and 23.1). With sign-in required it is limited to analysts and the Compliance Officer.
        if (auth.required && /^\/api\/(aml|mule|reports-due)(\/|$)/.test(url.pathname) && !['analyst', 'compliance_officer'].includes(auth.userOf(req).role))
          return json(res, 403, { error: 'Restricted to analysts and the Compliance Officer' });
      }
      if (routes[key]) return json(res, 200, await routes[key](req, url));
      let m;
      if (url.pathname === '/api/cases' && req.method === 'GET') return json(res, 200, { users: auth.required ? [auth.userOf(req)] : auth.list(), cases: cases.summary(), chain: cases.verify() });
      if ((m = url.pathname.match(/^\/api\/mule\/(NET-\d+)(\/review|\/str)?$/))) {
        const n = netById.get(m[1]); if (!n) return json(res, 404, { error: 'Network not found' });
        const user = auth.userOf(req), cid = 'MULE:' + n.id;
        if (!m[2] && req.method === 'GET') return json(res, 200, { net: n, state: cases.muleState(n.id), clock: clockFor(cases.muleState(n.id)), events: cases.forCase(cid), chain: cases.verify(), asOf: muleData.asOf, params: mule.params });
        if (m[2] === '/review' && req.method === 'POST') {
          const b = await body(req);
          cases.muleReview(n.id, user, b.action, b.reason, { maxScore: n.maxScore, accounts: n.accounts.map(a => a.id), inboundTotal: n.inboundTotal, outboundTotal: n.outboundTotal });
          return json(res, 200, { state: cases.muleState(n.id), clock: clockFor(cases.muleState(n.id)), events: cases.forCase(cid), chain: cases.verify() });
        }
        if (m[2] === '/str' && req.method === 'POST') {
          if (!user) return json(res, 401, { error: 'Choose who you are acting as' });
          const out = await narrateMule(mulefacts(n, muleData.asOf), { generate: llm });
          cases.logSummary(cid, user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok, kind: 'str_draft' });
          return json(res, 200, out);
        }
      }
      if (url.pathname === '/api/aml/triage' && req.method === 'POST') {
        const user = needUser(req), run = await amlRun(+url.searchParams.get('days') || 0), out = await amlCases(run), listed = new Map((await run.g.listAlerts()).map(a => [a.id, a]));
        const label = t => AML_TYPES[t]?.label ?? t, OPEN = ['open', 'escalated', 'suspicion'], items = [];
        for (const c of out.cases) { const st = cases.caseState(c.id); items.push({ id: c.id, kind: 'case', score: c.score, patterns: c.typologies.map(label), amount: c.largestAmount, open: OPEN.includes(st.status), clock: clockFor(st)?.state ?? null, status: st.status }); }
        for (const id of out.standalone) { const a = listed.get(id), st = cases.amlState(id); if (a) items.push({ id, kind: 'alert', score: a.score, patterns: [label(a.typology)], amount: a.total ?? null, open: OPEN.includes(st.status), clock: clockFor(st)?.state ?? null, status: st.status }); }
        const res_ = await triageAml(items, { generate: llm });
        cases.logSummary('AI:triage', user, { provider: res_.provider, factsHash: res_.factsHash, grounded: res_.grounding.ok, kind: 'triage', items: res_.items.length });
        return json(res, 200, { ...res_, ai: aiInfo });
      }
      if (url.pathname === '/api/aml/ask' && req.method === 'POST') {
        const user = needUser(req);
        if (!llm) throw Object.assign(new Error('No AI service is connected. Set TRACELANE_AI to openai or bedrock.'), { code: 409 });
        if (amlEngine !== 'neo4j') throw Object.assign(new Error('Ask-the-graph runs Cypher, so it needs the AML pages on Neo4j (TRACELANE_GRAPH=neo4j). The in-memory engine has no query language.'), { code: 409 });
        amlDs ??= generateAml(11, { scale: amlScale });
        const client = await amlClientReady(), b = await body(req);
        const out = await askGraph(b.question, { generate: llm, read: async (q, ms) => client.read(q, {}, ms) });
        cases.logSummary('AI:ask', user, { kind: 'ask', provider: aiInfo.provider, question: String(out.question).slice(0, 300), cypher: out.cypher, ran: out.ran, rows: out.rows.length });
        return json(res, 200, { ...out, ai: aiInfo });
      }
      if ((m = url.pathname.match(/^\/api\/aml\/cases\/([^/]+)(\/review|\/split|\/narrative)?$/))) {
        let id; try { id = decodeURIComponent(m[1]); } catch { return json(res, 400, { error: 'Bad case id' }); }
        const days = +url.searchParams.get('days') || 0, run = await amlRun(days), found = (await amlCases(run)).cases.find(c => c.id === id || c.alerts.some(a => 'CS-' + a === id));
        if (!found) return json(res, 404, { error: 'Case not found. It may have changed since you opened it.' });
        const cid = 'CASE:' + found.id, now_ = async () => { const c = (await amlCases(run)).cases.find(x => x.id === found.id); return { state: cases.caseState(found.id), clock: clockFor(cases.caseState(found.id)), events: cases.forCase(cid), chain: cases.verify(), members: c?.alerts ?? [] }; };
        if (!m[2] && req.method === 'GET') {
          const states = cases.amlSummary(), listed = new Map((await run.g.listAlerts()).map(a => [a.id, a]));
          return json(res, 200, { case: { ...found, members: found.alerts.map(i => ({ ...listed.get(i), ownStatus: states[i]?.status ?? 'open', typologyLabel: AML_TYPES[listed.get(i).typology]?.label })) }, state: found.state, clock: found.clock, events: cases.forCase(cid), chain: cases.verify(), days, params: CONS });
        }
        if (m[2] === '/review' && req.method === 'POST') { const b = await body(req); cases.caseReview(found.id, auth.userOf(req), b.action, b.reason, found.alerts); return json(res, 200, await now_()); }
        if (m[2] === '/narrative' && req.method === 'POST') {
          const user = needUser(req), b = await body(req), kind = b.kind === 'note' ? 'note' : 'str', asOf = amlDs.asOf - run.days * AML_DAY;
          const listed = new Map((await run.g.listAlerts()).map(a => [a.id, { ...a, typologyLabel: AML_TYPES[a.typology]?.label }]));
          const f = caseFacts({ ...found, status: cases.caseState(found.id).status, typologyLabels: found.typologies.map(t => AML_TYPES[t]?.label ?? t) }, listed, asOf);
          const out = await narrateAml(f, kind, { generate: llm });
          cases.logSummary(cid, user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok, kind: kind === 'str' ? 'str_draft' : 'case_note' });
          return json(res, 200, { ...out, ai: aiInfo });
        }
        if (m[2] === '/split' && req.method === 'POST') { const b = await body(req); cases.caseSplit(found.id, auth.userOf(req), b.alertId, b.reason, found.alerts); return json(res, 200, await now_()); }
      }
      if ((m = url.pathname.match(/^\/api\/aml\/([^/]+)(\/review|\/narrative)?$/))) {
        let id; try { id = decodeURIComponent(m[1]); } catch { return json(res, 400, { error: 'Bad alert id' }); }
        const days = +url.searchParams.get('days') || 0, run = await amlRun(days), d = await run.g.alert(id);
        if (!d) return json(res, 404, { error: 'Alert not found' });
        const cid = 'AML:' + id, now_ = () => ({ state: cases.amlState(id), clock: clockFor(cases.amlState(id)), events: cases.forCase(cid), chain: cases.verify() });
        if (!m[2] && req.method === 'GET') { const inC = (await amlCases(run)).cases.find(x => x.alerts.includes(id)); return json(res, 200, { ...d, ...now_(), inCase: inC ? { id: inC.id, size: inC.alerts.length, status: inC.state.status } : null, cypher: AQ.DETECTIONS[d.alert.typology], params: AML_P, bnm: BNM_MAP[d.alert.typology], bnmDoc: BNM_DOC, days }); }
        if (m[2] === '/narrative' && req.method === 'POST') {
          const user = needUser(req), b = await body(req), kind = b.kind === 'note' ? 'note' : 'str', row = (await run.g.listAlerts()).find(a => a.id === id);
          const f = caseFacts({ id, alerts: [id], score: row.score, severity: row.severity, customers: row.owners ?? [], typologies: [AML_TYPES[row.typology]?.label ?? row.typology], largestAmount: row.total ?? null, status: cases.amlState(id).status, why: [], weak: [] },
            new Map([[id, { ...row, typologyLabel: AML_TYPES[row.typology]?.label }]]), amlDs.asOf - run.days * AML_DAY);
          const out = await narrateAml(f, kind, { generate: llm });
          cases.logSummary(cid, user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok, kind: kind === 'str' ? 'str_draft' : 'case_note' });
          return json(res, 200, { ...out, ai: aiInfo });
        }
        if (m[2] === '/review' && req.method === 'POST') {
          const b = await body(req);
          cases.amlReview(id, auth.userOf(req), b.action, b.reason, { typology: d.alert.typology, score: d.alert.score, total: d.alert.total ?? null });
          return json(res, 200, now_());
        }
      }
      if (url.pathname === '/api/audit' && req.method === 'GET') {
        const n = Math.min(500, +url.searchParams.get('limit') || 100);
        return json(res, 200, { chain: cases.verify(), total: cases.events.length, events: cases.events.slice(-n).reverse() });
      }
      if (req.method === 'POST' && (m = url.pathname.match(/^\/api\/cases\/([\w-]+)\/summary$/))) {
        needGraph(); const d = await applicationDetail(m[1]); if (!d) return json(res, 404, { error: 'Application not found' });
        const user = auth.userOf(req), f = factsFor(d.app, d.today), out = await narrate(f, { generate: llm });
        cases.logSummary(m[1], user, { provider: out.provider, factsHash: out.factsHash, grounded: out.grounding.ok });
        return json(res, 200, { ...out, facts: undefined });
      }
      if ((m = url.pathname.match(/^\/api\/cases\/([\w-]+)(\/decision|\/approval|\/reopen)?$/))) {
        needGraph();
        const [, id, act] = m, user = auth.userOf(req);
        if (!act && req.method === 'GET') {
          const d = await applicationDetail(id); if (!d) return json(res, 404, { error: 'Application not found' });
          return json(res, 200, { app: d.app, today: d.today, state: cases.state(id), events: cases.forCase(id), chain: cases.verify(), generatedAt: now() });
        }
        if (act && req.method === 'POST') {
          const b = await body(req);
          if (act === '/decision') {
            const d = await applicationDetail(id); if (!d) return json(res, 404, { error: 'Application not found' });
            const t = d.today, snapshot = { recommended: t.decision.decision, summary: t.decision.summary, score: t.score, reviewAt: REVIEW_AT, ruleDecision: t.rules.decision, parts: t.parts, story: t.story, asOf: t.asOf, nearestFraudHops: t.nearestFraudHops, cluster: t.cluster, checks: t.rules.checks };
            cases.decide(id, user, b.decision, b.reason, snapshot);
          } else if (act === '/approval') cases.approve(id, user, !!b.approved, b.reason);
          else cases.reopen(id, user, b.reason);
          return json(res, 200, { state: cases.state(id), events: cases.forCase(id), chain: cases.verify() });
        }
      }
      if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/applications\/([\w-]+)(\/graph|\/compare)?$/))) {
        needGraph();
        const [, id, sub] = m, mode = url.searchParams.get('asOf') === 'submission' ? 'submission' : 'today';
        let out;
        if (!sub) out = await applicationDetail(id);
        else if (sub === '/compare') out = await compare(id, mode);
        else { const a = await graph.getApp(id); out = a && await graph.subgraph(id, asOfFor(a, mode)); }
        return out ? json(res, 200, out) : json(res, 404, { error: 'Application not found' });
      }
      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? '/index.html' : url.pathname;
        const path = normalize(join(root, 'public', file));
        if (!path.startsWith(join(root, 'public')) || !existsSync(path)) { res.writeHead(404, SEC); return res.end('Not found'); }
        res.writeHead(200, { ...SEC, 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        return res.end(await readFile(path));
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { json(res, [400, 401, 403, 409, 429, 502, 503].includes(e.code) ? e.code : 500, { error: e.message }); if (!e.code) log(e); }
  });
  return { server, graph: () => graph, ds, state, cases, auth, close: async () => { server.close(); await graph?.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await createApp().catch(e => { if (/TRACELANE_|AML pages are set/.test(e.message)) { console.error('Cannot start: ' + e.message); process.exit(1); } throw e; });
  const port = +process.env.PORT || 8600;
  const host = process.env.HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== 'localhost' && !app.auth.required) { console.error('Refusing to listen on ' + host + ' in demo mode. Set TRACELANE_AUTH=required first.'); process.exit(1); }
  app.server.listen(port, host, () => console.log(`TraceLane Graph on http://${host}:${port}  (graph: ${app.state.engine}${app.state.engine === 'neo4j' ? ' · ' + app.state.place : ''}, sign-in: ${app.auth.required ? 'required' : 'demo'})`));
}
