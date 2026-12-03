const main = document.querySelector('#main');
const sidebar = document.querySelector('.sidebar');
const nav = document.querySelector('#nav');
const account = document.querySelector('#account');
const notice = document.querySelector('#notice');
const state = { session: null, settings: null, assessment: null };
const statuses = {
  approve: 'Approved', decline: 'Declined', refer: 'In review',
  needs_information: 'Needs information', assessment_pending: 'Assessment pending',
  pass: 'Passed', fail: 'Failed'
};
const assessmentNames = { initial: 'Initial assessment', retry: 'Graph retry', replay: 'Historical replay', reassess: 'Reassessment' };
const dateFormatter = new Intl.DateTimeFormat('en-MY', { dateStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur' });
const fields = {
  name: 'Applicant name', identity: 'Synthetic identity', dealer: 'Dealer outlet', income: 'Monthly income',
  commitments: 'Monthly commitments', vehicleValue: 'Vehicle value', downPayment: 'Down payment',
  term: 'Term in months', mobile: 'Applicant mobile', office: 'Dealer office contact', referee: 'Referee contact',
  lender: 'Fictional lender name', product: 'Product name', currency: 'Currency code', minIncome: 'Minimum income',
  maxDsr: 'Maximum debt-service ratio (%)', maxLtv: 'Maximum loan-to-value (%)', apr: 'Annual interest rate (%)',
  maxTerm: 'Maximum term in months', instalment: 'Monthly instalment', dsr: 'Debt-service ratio', ltv: 'Loan-to-value',
  minimum: 'Minimum', maximum: 'Maximum', principal: 'Financing amount', missing: 'Missing fields'
};
const relationshipNames = { APPLICANT: 'Applicant identity', AT_DEALER: 'Dealer outlet', USES_CONTACT: 'Contact recorded', CASE_CONTACT: 'Case contact' };
const roles = { applicant_mobile: 'Applicant mobile', dealer_office: 'Dealer office number', referee: 'Referee contact', case_identifier: 'Fraud case identifier' };
const pathNames = { direct_match: 'Direct mobile match', confirmed_chain: 'Extended fraud path', dealer_context: 'Shared dealer office' };
const pathDescriptions = {
  direct_match: 'The verified mobile appears on an earlier application with a different identity.',
  confirmed_chain: 'A second identifier on that earlier application leads to a fraud case confirmed by the evidence cutoff.',
  dealer_context: 'The same office number was recorded on multiple applications. The policy treats this as dealer context.'
};

const escape = value => String(value ?? '—').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const formatTime = value => value ? new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC').replace('Z', ' UTC') : '—';
const status = value => '<span class="status ' + escape(value) + '">' + escape(statuses[value] ?? value) + '</span>';
const can = permission => state.session?.principal?.permissions.includes(permission);
const applicationUrl = id => '/applications/' + encodeURIComponent(id);
const heading = (title, text = '') => '<div class="heading"><h1>' + escape(title) + '</h1>' +
  (text ? '<p class="muted">' + escape(text) + '</p>' : '') + '</div>';
const definition = entries => '<dl class="meta">' + entries.map(([label, value]) =>
  '<div><dt>' + escape(label) + '</dt><dd>' + escape(value) + '</dd></div>').join('') + '</dl>';

async function api(path, data, idempotencyKey) {
  const options = data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  };
  if (idempotencyKey) options.headers['Idempotency-Key'] = idempotencyKey;
  const response = await fetch('/api' + path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function notify(text) {
  notice.textContent = text;
  clearTimeout(state.noticeTimer);
  state.noticeTimer = setTimeout(() => { notice.textContent = ''; }, 6000);
}

function task(control, fn) {
  return async event => {
    event.preventDefault();
    if (control.disabled) return;
    control.disabled = true;
    const pending = control.dataset.pending;
    const label = control.textContent;
    if (pending) control.textContent = pending;
    try { await fn(event); }
    catch (error) { notify(error.message); }
    finally {
      control.disabled = false;
      if (pending) control.textContent = label;
    }
  };
}

function setPage(html) {
  main.innerHTML = html;
  main.setAttribute('aria-busy', 'false');
  document.title = (main.querySelector('h1')?.textContent ?? 'Workspace') + ' | TraceLane';
}

function signIn() {
  setPage('<div class="signin-layout"><div class="signin-brand"><span class="mark" aria-hidden="true">T</span>' +
    '<span><strong>TraceLane</strong><small>Loan decisioning</small></span></div>' +
    '<section class="card signin"><h1>Sign in</h1><form id="login">' +
    '<label>Username<input required name="username" autocomplete="username" autocapitalize="none" spellcheck="false"></label>' +
    '<div><label for="password">Password</label><div class="password-field">' +
    '<input required id="password" type="password" name="password" autocomplete="current-password">' +
    '<button type="button" class="quiet" data-password-toggle aria-controls="password">Show</button></div></div>' +
    '<p class="error form-error" role="alert"></p><button type="submit" data-pending="Signing in…">Sign in</button></form></section></div>');
  const form = document.querySelector('#login');
  const password = form.elements.password;
  const toggle = form.querySelector('[data-password-toggle]');
  const setPasswordVisibility = visible => {
    password.type = visible ? 'text' : 'password';
    toggle.textContent = visible ? 'Hide' : 'Show';
    toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  };
  setPasswordVisibility(false);
  toggle.addEventListener('click', () => setPasswordVisibility(password.type === 'password'));
  const errorMessage = form.querySelector('.form-error');
  form.addEventListener('submit', task(form.querySelector('[type="submit"]'), async () => {
    errorMessage.textContent = '';
    try {
      await api('/login', Object.fromEntries(new FormData(form)));
    } catch (error) {
      errorMessage.textContent = error.message;
      return;
    }
    await start();
    main.focus();
  }));
}

function input(field, options = {}) {
  const { type = 'text', value = '', required = false, attrs = '', label = fields[field] } = options;
  return '<label>' + escape(label) + '<input name="' + field + '" type="' + type + '" value="' + escape(value) + '" ' +
    (required ? 'required ' : '') + attrs + '></label>';
}

function table(apps, empty, fromReview = false) {
  if (!apps.length) return '<p class="empty-state">' + escape(empty) + '</p>';
  return '<div class="scroll"><table class="application-list" role="table"><thead role="rowgroup"><tr role="row">' +
    '<th scope="col" role="columnheader">Applicant</th><th scope="col" role="columnheader">Status</th>' +
    '<th scope="col" role="columnheader">Reason</th><th scope="col" role="columnheader">Submitted</th></tr></thead><tbody role="rowgroup">' +
    apps.map(app => '<tr role="row"><th scope="row" role="rowheader"><a href="' + applicationUrl(app.id) +
      (fromReview ? '?from=review' : '') + '">' + escape(app.name ?? 'Unnamed applicant') +
      '<small>' + escape(app.id) + '</small></a></th><td role="cell">' + status(app.status) +
      '</td><td class="application-reason" role="cell">' + escape(app.reason) +
      '</td><td role="cell"><time datetime="' + escape(app.createdAt) + '">' + escape(dateFormatter.format(new Date(app.createdAt))) +
      '</time></td></tr>').join('') +
    '</tbody></table></div>';
}

const financial = ['income', 'commitments', 'vehicleValue', 'downPayment', 'term'];
const formatValue = (key, value, currency) => {
  if (['dsr', 'ltv', 'apr'].includes(key) && typeof value === 'number') return (value * 100).toFixed(2) + '%';
  if (['income', 'commitments', 'vehicleValue', 'downPayment', 'principal', 'instalment', 'minIncome'].includes(key) && typeof value === 'number') {
    return currency + ' ' + new Intl.NumberFormat('en-MY', { maximumFractionDigits: 2 }).format(value);
  }
  if (key === 'dealer') return state.settings.outlets[value] ?? value;
  if (Array.isArray(value)) return value.map(item => fields[item] ?? item).join(', ') || 'None';
  return value;
};

async function applications() {
  const apps = await api('/applications');
  const counts = new Map();
  for (const app of apps) counts.set(app.status, (counts.get(app.status) ?? 0) + 1);
  const quickFilters = [
    ['', 'All applications', apps.length], ['refer', 'In review', counts.get('refer') ?? 0],
    ['assessment_pending', 'Assessment pending', counts.get('assessment_pending') ?? 0]
  ];
  setPage('<div class="page-header">' + heading('Applications') +
    (can('submit') ? '<a class="button" href="/applications/new"><span aria-hidden="true">+</span> New application</a>' : '') + '</div>' +
    '<div class="quick-filters" role="group" aria-label="Quick status filters">' + quickFilters.map(([value, label, count]) =>
      '<button class="metric" data-status="' + value + '" aria-pressed="' + (value === '') + '"><span>' + label +
      '</span><strong>' + count + '</strong></button>').join('') + '</div>' +
    '<section class="card list-card"><div class="list-header"><h2>Recent applications</h2>' +
    '<div class="list-filters"><label><span class="sr-only">Search applications</span><input type="search" id="application-search" ' +
    'placeholder="Search by name or ID"></label><label><span class="sr-only">Filter by status</span><select id="application-status">' +
    '<option value="">All statuses</option>' + Object.keys(statuses).filter(key => key !== 'pass' && key !== 'fail')
      .map(key => '<option value="' + key + '">' + statuses[key] + '</option>').join('') +
    '</select></label></div></div><p class="sr-only" id="result-count" role="status"></p><div id="application-results"></div></section>');
  const search = main.querySelector('#application-search');
  const filter = main.querySelector('#application-status');
  const results = main.querySelector('#application-results');
  const countAnnouncement = main.querySelector('#result-count');
  const buttons = main.querySelectorAll('[data-status]');
  const update = () => {
    const query = search.value.trim().toLowerCase();
    const matches = apps.filter(app => (!filter.value || app.status === filter.value) &&
      (!query || app.id.toLowerCase().includes(query) || app.name?.toLowerCase().includes(query)));
    results.innerHTML = table(matches, apps.length ? 'No applications match your filters.' : 'No applications submitted yet.');
    countAnnouncement.textContent = matches.length + (matches.length === 1 ? ' application' : ' applications');
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.status === filter.value));
  };
  search.addEventListener('input', update);
  filter.addEventListener('change', update);
  for (const button of buttons) button.addEventListener('click', () => {
    filter.value = button.dataset.status;
    update();
  });
  update();
}

function newApplication() {
  if (!can('submit')) {
    setPage(heading('New application') +
      '<p>Your account does not have permission to submit applications.</p><a href="/">Back to applications</a>');
    return;
  }
  const { scenarios, outlets, policy } = state.settings;
  const manual = '<section class="card form-card"><form id="application-form"><fieldset><legend>Applicant and dealer</legend><div class="columns">' +
    input('name', { attrs: 'maxlength="100"' }) + input('identity', { attrs: 'maxlength="100"' }) +
    '<label>Dealer outlet<select name="dealer"><option value="">Select outlet</option>' +
    Object.entries(outlets).map(([id, label]) => '<option value="' + id + '">' + escape(label) + '</option>').join('') +
    '</select></label></div></fieldset><fieldset><legend>Financing</legend><div class="columns">' + financial.map(field => input(field, {
      type: 'number', attrs: (field === 'term' ? 'step="1"' : 'step="0.01"') +
        (['income', 'vehicleValue', 'term'].includes(field) ? ' min="1"' : ' min="0"') + ' max="10000000"',
      label: fields[field] + (field === 'term' ? '' : ' (' + policy.settings.currency + ')')
    })).join('') + '</div></fieldset><details class="inline-disclosure"><summary>Contact numbers <small>Optional</small></summary>' +
    '<p id="contact-help" class="muted">Use synthetic numbers of 10 or 11 digits starting with 0.</p><div class="columns">' +
    ['mobile', 'office', 'referee'].map(field => input(field, {
      type: 'tel', attrs: 'pattern="0[0-9]{9,10}" maxlength="11" aria-describedby="contact-help"'
    })).join('') +
    '</div></details><p class="error form-error" role="alert"></p><div class="actions">' +
    '<button data-pending="Assessing…">Submit and assess</button><a class="button quiet" href="/">Cancel</a></div></form></section>';
  const fixtures = '<section class="card sample-card"><h2>Sample assessment</h2><p class="muted">Use prefilled demo data to try an assessment.</p>' +
    '<form id="scenario-form"><label>Scenario<select id="scenario" name="scenario">' +
    Object.entries(scenarios).map(([id, item]) => '<option value="' + id + '">' + escape(item.label) + '</option>').join('') +
    '</select></label><p class="sample-outcome" id="expected" role="status"></p><p class="error form-error" role="alert"></p>' +
    '<button class="secondary" data-pending="Assessing…">Run sample assessment</button></form></section>';
  setPage('<a class="back-link" href="/"><span aria-hidden="true">‹</span> Applications</a>' +
    heading('New application', 'Enter synthetic vehicle financing details.') +
    '<div class="split new-application">' + manual + fixtures + '</div>');
  const select = document.querySelector('#scenario');
  const expected = () => {
    document.querySelector('#expected').textContent = 'Baseline outcome: ' + scenarios[select.value].expected;
  };
  select.addEventListener('change', expected);
  expected();
  for (const id of ['application-form', 'scenario-form']) {
    const form = document.querySelector('#' + id);
    form.addEventListener('invalid', event => {
      const section = event.target.closest('details');
      if (section) section.open = true;
    }, true);
    let priorPayload;
    let requestKey;
    form.addEventListener('submit', task(form.querySelector('button'), async () => {
      const errorMessage = form.querySelector('.form-error');
      errorMessage.textContent = '';
      const data = Object.fromEntries(new FormData(form));
      for (const field of financial) if (field in data) data[field] = data[field] === '' ? null : Number(data[field]);
      const serialized = JSON.stringify(data);
      if (serialized !== priorPayload) requestKey = crypto.randomUUID();
      priorPayload = serialized;
      try {
        const item = await api('/applications', data, requestKey);
        location.href = applicationUrl(item.id);
      } catch (error) {
        errorMessage.textContent = error.message;
      }
    }));
  }
}

async function queue() {
  const apps = await api('/reviews');
  setPage(heading('Review queue', apps.length + (apps.length === 1 ? ' application awaiting review' : ' applications awaiting review')) +
    '<section class="card list-card">' + table(apps, 'No applications are waiting for review.', true) + '</section>');
}

async function policies() {
  const entries = await api('/policies');
  const current = entries[0];
  const ratios = ['maxDsr', 'maxLtv', 'apr'];
  const stringFields = ['lender', 'product', 'currency'];
  const policyField = ([field, value]) => input(field, {
    value: ratios.includes(field) ? Math.round(value * 1_000_000) / 10_000 : value,
    required: true, type: stringFields.includes(field) ? 'text' : 'number',
    attrs: ratios.includes(field) ? 'min="0" max="100" step="any"' :
      field === 'maxTerm' ? 'step="1" min="1" max="120"' : field === 'minIncome' ? 'step="any" min="0" max="10000000"' :
        field === 'currency' ? 'pattern="[A-Z]{3}" maxlength="3"' : 'maxlength="80"'
  });
  const groupedFields = Object.entries(current.settings);
  const form = '<form id="policy-form"><fieldset><legend>Lender and product</legend><div class="columns">' +
    groupedFields.filter(([field]) => stringFields.includes(field)).map(policyField).join('') +
    '</div></fieldset><fieldset><legend>Credit thresholds</legend><div class="columns">' +
    groupedFields.filter(([field]) => !stringFields.includes(field)).map(policyField).join('') +
    '</div></fieldset><p class="error form-error" role="alert"></p><div class="actions">' +
    '<button data-pending="Publishing…">Publish new version</button></div></form>';
  setPage(heading('Policy settings') +
    '<section class="card form-card"><div class="card-heading"><h2>Current policy</h2><span class="version">Version ' + current.version + '</span></div>' +
    (can('policy') ? form :
      definition(Object.entries(current.settings).map(([field, value]) => [
        fields[field], ratios.includes(field) ? (value * 100).toFixed(2) + '%' : value
      ]))) + '</section><section class="card"><h2>Published versions</h2><div class="scroll"><table><thead><tr><th>Version</th>' +
    '<th>Lender and product</th><th>Thresholds</th><th>Published</th><th>Published by</th></tr></thead><tbody>' +
    entries.map(row => '<tr><td>v' + row.version + '</td><td>' + escape(row.settings.lender + ' · ' + row.settings.product) +
      '</td><td>' + escape('Income ≥ ' + row.settings.currency + ' ' + row.settings.minIncome +
        ' · DSR ≤ ' + (row.settings.maxDsr * 100).toFixed(2) + '% · LTV ≤ ' + (row.settings.maxLtv * 100).toFixed(2) +
        '% · APR ' + (row.settings.apr * 100).toFixed(2) + '% · Term ≤ ' + row.settings.maxTerm + ' months') +
      '</td><td>' + escape(formatTime(row.published_at)) + '</td><td>' + escape(row.actor) + '</td></tr>').join('') +
    '</tbody></table></div></section>');
  if (!can('policy')) return;
  const editor = document.querySelector('#policy-form');
  editor.addEventListener('submit', task(editor.querySelector('button'), async () => {
    const errorMessage = editor.querySelector('.form-error');
    errorMessage.textContent = '';
    const data = Object.fromEntries(new FormData(editor));
    for (const field of Object.keys(data)) if (!stringFields.includes(field)) data[field] = Number(data[field]) / (ratios.includes(field) ? 100 : 1);
    let saved;
    try {
      saved = await api('/policies', data);
    } catch (error) {
      errorMessage.textContent = error.message;
      return;
    }
    state.settings = await api('/settings');
    renderAccount();
    await policies();
    main.focus();
    notify('Published policy v' + saved.version + '.');
  }));
}

function ruleResults(assessment, currency) {
  return '<div class="scroll"><table><thead><tr><th>Policy check</th><th>Result</th><th>Inputs and limits</th></tr></thead><tbody>' +
    assessment.credit.checks.map(check => '<tr><td>' + escape(check.label) + '</td><td>' + status(check.passed ? 'pass' : 'fail') +
      '</td><td>' + Object.entries(check.inputs).map(([key, value]) => escape((fields[key] ?? key) + ' · ' +
        (key === 'maximum' && ['ltv', 'affordability'].includes(check.id) ? (value * 100).toFixed(2) + '%' :
          formatValue(key, value, currency)))).join('<br>') + '</td></tr>').join('') + '</tbody></table></div>';
}

async function detail(id) {
  const app = await api('/applications/' + id);
  const selected = app.history.find(item => item.id === state.assessment) ??
    app.history.find(item => item.id === app.currentAssessment);
  const current = selected?.id === app.currentAssessment;
  const view = selected ? (await api('/policies')).find(item => item.version === selected.policyVersion) : state.settings.policy;
  const currency = view.settings.currency;
  const reviewForm = can('review') && current && app.status === 'refer' ? '<form id="review-form" class="card">' +
    '<h2>Resolve referral</h2><label>Final decision<select name="decision" required><option value="">Select a decision</option><option value="approve">Approve</option>' +
    '<option value="decline">Decline</option></select></label><label class="reason-input">Review reason<textarea name="reason" maxlength="1500" required></textarea></label>' +
    '<p class="error form-error" role="alert"></p><button data-pending="Recording…">Record final decision</button></form>' : '';
  const action = (type, label, style = 'secondary') =>
    '<button class="' + style + '" data-assess="' + type + '" data-pending="Assessing…">' + label + '</button>';
  let primaryAction = '';
  let otherActions = '';
  if (can('assess')) {
    if (app.unfinished) primaryAction = action('resume', 'Resume assessment', 'primary');
    else if (current && app.status === 'assessment_pending') primaryAction = action('retry', 'Retry graph check', 'primary');
    else if (current && app.status !== 'refer') otherActions += action('reassess', 'Reassess with current policy');
    if (selected && selected.kind !== 'replay') otherActions += action('replay', 'Replay at original cutoff');
  }
  const mock = state.session.mock ? '<section class="card"><h2>Local integration mock</h2><div class="actions">' +
    '<button class="secondary" data-mock="viewer">Launch as mock viewer</button>' +
    '<button class="secondary" data-mock="reviewer">Launch as mock reviewer</button></div></section>' : '';
  const history = app.history.length ? '<label class="assessment-select">Assessment history<select id="assessment">' +
    app.history.map(item => '<option value="' + item.id + '"' + (item.id === selected?.id ? ' selected' : '') + '>' +
      escape((assessmentNames[item.kind] ?? item.kind) + ' · v' + item.policyVersion + ' · ' + statuses[item.recommendation] +
        ' · ' + formatTime(item.recordedAt) + (item.id === app.currentAssessment ? ' · Current' : '')) +
      '</option>').join('') + '</select></label>' : '<p>Assessment processing has not finished.</p>';
  const historyOpen = main.querySelector('#assessment-options')?.open || !current;
  const returnToQueue = location.search === '?from=review';
  setPage('<a class="back-link" href="' + (returnToQueue ? '/review' : '/') + '"><span aria-hidden="true">‹</span> ' +
    (returnToQueue ? 'Review queue' : 'Applications') + '</a>' +
    heading(app.snapshot.name ?? 'Unnamed applicant', app.id + (app.scenario ? ' · ' + state.settings.scenarios[app.scenario].label : '')) +
    '<section class="card decision-card"><div><h2>Current decision</h2>' + status(app.status) + '<p class="reason">' + escape(app.reason) +
    '</p></div>' + primaryAction + '</section>' +
    (app.history.length || otherActions ? '<details id="assessment-options" class="card disclosure"' + (historyOpen ? ' open' : '') +
      '><summary>Assessment history and actions</summary><div>' + history +
      (otherActions ? '<div class="actions">' + otherActions + '</div>' : '') + '</div></details>' : '') +
    (selected && !current ? '<p class="history-notice" role="status">The evidence and policy checks below are from an earlier assessment.</p>' : '') +
    (selected ? '<section class="card evidence-card"><h2>Fraud evidence</h2><div id="evidence"></div></section>' : '') +
    reviewForm +
    (selected ? '<details class="card disclosure"><summary>Credit policy checks</summary><div>' + ruleResults(selected, currency) +
      '</div></details><div class="split"><details class="card disclosure"><summary>Application snapshot</summary>' +
      definition(Object.entries(selected.snapshot).map(([key, value]) => [fields[key], formatValue(key, value, currency)])) +
      '</details><details class="card disclosure"><summary>Decision audit</summary>' +
      definition([
        ['Original recommendation', statuses[selected.recommendation]], ['Policy version', 'v' + selected.policyVersion],
        ['Graph rule version', selected.graphVersion], ['Evidence cutoff', formatTime(selected.asOf)],
        ['Assessment recorded', formatTime(selected.recordedAt)], ['Reason', selected.reason]
      ]) + (selected.review ? definition([
        ['Final decision', statuses[selected.review.decision]], ['Reviewed by', selected.review.reviewer],
        ['Reviewed at', formatTime(selected.review.recorded_at)], ['Review reason', selected.review.reason]
      ]) : '') + '</details></div>' : '') + mock);
  if (selected) {
    document.querySelector('#assessment').addEventListener('change', event => {
      state.assessment = event.target.value;
      detail(id).then(() => document.querySelector('#assessment').focus()).catch(error => notify(error.message));
    });
    showGraph(app.id, selected.graph);
  }
  for (const button of main.querySelectorAll('[data-assess]')) {
    const type = button.dataset.assess;
    const requestKey = crypto.randomUUID();
    button.addEventListener('click', task(button, async () => {
      const result = await api('/applications/' + id + '/' + type,
        { assessmentId: type === 'resume' ? app.unfinished : selected.id }, requestKey);
      state.assessment = result.id;
      await detail(id);
      main.focus();
      if (type === 'replay') notify('Historical replay complete. The current decision is unchanged.');
    }));
  }
  const form = document.querySelector('#review-form');
  if (form) form.addEventListener('submit', task(form.querySelector('button'), async () => {
    const errorMessage = form.querySelector('.form-error');
    errorMessage.textContent = '';
    try {
      await api('/applications/' + id + '/review', {
        assessmentId: selected.id, ...Object.fromEntries(new FormData(form))
      });
    } catch (error) {
      errorMessage.textContent = error.message;
      return;
    }
    await detail(id);
    main.focus();
    notify('Final review decision recorded.');
  }));
  for (const button of main.querySelectorAll('[data-mock]')) {
    button.addEventListener('click', task(button, async () => {
      const { ticket } = await api('/integration/mock-ticket', { role: button.dataset.mock, applicationId: id });
      const form = document.createElement('form');
      form.action = '/integration/ebuddy/launch';
      form.method = 'post';
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'ticket';
      input.value = ticket;
      form.append(input);
      document.body.append(form);
      form.submit();
    }));
  }
}

function showGraph(root, graph) {
  const container = document.querySelector('#evidence');
  if (graph.status !== 'complete') {
    container.innerHTML = '<p class="evidence-note">' +
      (graph.status === 'skipped' ? 'Fraud check skipped because the credit policy checks did not pass.' :
        'Fraud check unavailable. Retry when Neo4j is reachable.') + '</p>';
    return;
  }
  const evidence = graph.evidence;
  const pathTypes = [...new Set(evidence.paths.map(path => path.kind).filter(kind => kind !== 'context'))];
  const initialPath = evidence.paths.findIndex(path => path.kind === 'confirmed_chain');
  const options = '<option value="all">All evidence</option>' + pathTypes.flatMap(kind => {
    const matches = evidence.paths.map((path, index) => ({ path, index })).filter(item => item.path.kind === kind);
    return matches.map(({ index }, matchIndex) => '<option value="' + index + '">' + escape(pathNames[kind] +
      (matches.length > 1 ? ' ' + (matchIndex + 1) : '')) + '</option>');
  }).join('');
  container.innerHTML = '<ul class="evidence-checks">' + graph.checks.map(item => '<li><strong>' + escape(item.label) +
    '</strong><span>' + item.matches + (item.matches === 1 ? ' match' : ' matches') + '</span></li>').join('') + '</ul>' +
    '<details class="inline-disclosure graph-details"' + (pathTypes.length ? ' open' : '') + '><summary>Relationship graph</summary>' +
    '<div class="actions"><label>Evidence path<select id="path">' + options + '</select></label></div><p class="muted" id="path-description"></p>' +
    '<ol id="path-entities" class="path-entities" aria-label="Entities in evidence path" hidden></ol>' +
    '<div class="graph-layout"><div class="graph-scroll" tabindex="0" aria-label="Scrollable relationship graph">' +
    '<div class="graph-surface"></div></div><aside class="inspect" aria-live="polite"></aside></div></details>';
  const disclosure = container.querySelector('.graph-details');
  const select = container.querySelector('#path');
  const entities = container.querySelector('#path-entities');
  if (initialPath >= 0) select.value = String(initialPath);
  const draw = () => {
    if (!disclosure.open) return;
    const path = select.value === 'all' ? null : evidence.paths[Number(select.value)];
    container.querySelector('#path-description').textContent = path
      ? pathDescriptions[path.kind] : 'Select a node or numbered relationship to inspect its provenance.';
    entities.hidden = !path;
    entities.innerHTML = path ? path.nodes.map(id =>
      '<li>' + escape(evidence.nodes.find(node => node.id === id)?.label ?? id) + '</li>').join('') : '';
    plot(root, container, evidence, path);
  };
  disclosure.addEventListener('toggle', draw);
  select.addEventListener('change', draw);
  draw();
}

function plot(root, container, evidence, path) {
  const surface = container.querySelector('.graph-surface');
  const paper = container.querySelector('.graph-scroll');
  const inspect = container.querySelector('.inspect');
  const nodes = evidence.nodes.filter(node => !path || path.nodes.includes(node.id));
  const edges = evidence.edges.filter(edge => !path || path.edges.includes(edge.id));
  if (!nodes.length) {
    surface.textContent = 'No relationship evidence returned.';
    inspect.replaceChildren();
    return;
  }
  const ranks = new Map([[root, 0]]);
  if (path?.kind === 'confirmed_chain') {
    path.nodes.forEach((id, index) => ranks.set(id, index));
  } else {
    const queue = [root];
    for (const id of queue) {
      for (const edge of edges) {
        const other = edge.from === id ? edge.to : edge.to === id ? edge.from : null;
        if (other && !ranks.has(other)) {
          ranks.set(other, ranks.get(id) + 1);
          queue.push(other);
        }
      }
    }
  }
  const columns = [];
  for (const node of nodes) (columns[ranks.get(node.id) ?? 0] ??= []).push(node);
  const width = Math.max(paper.clientWidth, columns.length * 160);
  const height = Math.max(210, Math.max(...columns.map(column => column.length)) * 66 + 30);
  const positions = new Map();
  columns.forEach((column, col) => column.forEach((node, row) => {
    positions.set(node.id, {
      x: (col + 0.5) * width / columns.length,
      y: (row + 1) * height / (column.length + 1)
    });
  }));
  surface.style.width = width + 'px';
  surface.style.height = height + 'px';
  surface.replaceChildren();
  const canvas = document.createElement('canvas');
  const density = window.devicePixelRatio || 1;
  canvas.width = width * density;
  canvas.height = height * density;
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  canvas.setAttribute('aria-hidden', 'true');
  surface.append(canvas);
  const ctx = canvas.getContext('2d');
  ctx.scale(density, density);
  ctx.strokeStyle = '#7589b5';
  ctx.lineWidth = 1.5;

  function control(css, x, y, html, label, data) {
    const item = document.createElement('button');
    item.className = css;
    item.style.left = x + 'px';
    item.style.top = y + 'px';
    item.innerHTML = html;
    item.setAttribute('aria-label', label);
    item.setAttribute('aria-pressed', 'false');
    item.addEventListener('click', () => {
      surface.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      item.setAttribute('aria-pressed', 'true');
      inspect.innerHTML = '<h3>' + escape(label) + '</h3>' + definition(data);
    });
    surface.append(item);
    return item;
  }

  const midpointGroups = new Map();
  edges.forEach((edge, index) => {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (!from || !to) return;
    const centerX = (from.x + to.x) / 2;
    const centerY = (from.y + to.y) / 2;
    const midpoint = Math.round(centerX) + ':' + Math.round(centerY);
    const occurrence = midpointGroups.get(midpoint) ?? 0;
    midpointGroups.set(midpoint, occurrence + 1);
    const y = centerY + occurrence * 26;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(centerX, y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    const title = relationshipNames[edge.type] ?? edge.type;
    control('graph-edge', centerX, y, String(index + 1), 'Relationship ' + (index + 1) + ' · ' + title, [
      ['Relationship', title], ['Contact role', roles[edge.role] ?? '—'],
      ['Source', edge.source], ['Known at', formatTime(edge.knownAt)],
      ['Verification', edge.role === 'applicant_mobile' ? (edge.verifiedAt ? formatTime(edge.verifiedAt) : 'Unverified by cutoff') : 'Not applicable'],
      ['From', nodes.find(node => node.id === edge.from)?.label], ['To', nodes.find(node => node.id === edge.to)?.label]
    ]);
  });
  let start;
  for (const node of nodes) {
    const { x, y } = positions.get(node.id);
    const provenance = edges.filter(edge => edge.from === node.id || edge.to === node.id)
      .sort((a, b) => a.knownAt.localeCompare(b.knownAt))[0];
    const type = { Application: 'Application', Identity: 'Applicant identity', Contact: 'Masked contact', Dealer: 'Dealer outlet', FraudCase: 'Fraud case' }[node.type];
    const nodeDetails = [['Entity', type], ['Evidence source', node.confirmationSource ?? provenance?.source],
      [node.confirmedAt ? 'Confirmation known at' : 'First known in this path', formatTime(node.confirmedAt ?? provenance?.knownAt)]
    ];
    if (node.type === 'Application') nodeDetails.splice(1, 0, ['Application ID', node.id]);
    const button = control('graph-node', x, y, '<small>' + escape(type) + '</small>' + escape(node.label), node.label, nodeDetails);
    if (node.id === root) start = button;
  }
  start?.click();
}

function renderAccount() {
  const person = state.session.principal;
  sidebar.hidden = !person;
  document.body.classList.toggle('signed-in', Boolean(person));
  nav.hidden = !person;
  if (!person) { account.replaceChildren(); return; }
  const applicationSection = location.search === '?from=review' ? '/review' : '/';
  for (const link of nav.querySelectorAll('a')) {
    const active = link.pathname === location.pathname ||
      (link.pathname === applicationSection && location.pathname.startsWith('/applications/'));
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const name = person.username ?? person.subject.split(':').pop();
  const role = person.permissions.includes('review') ? 'Reviewer' : person.permissions.includes('submit') ? 'Operator' : 'Viewer';
  const avatar = /^[a-z0-9]{1,2}$/i.test(name) ? name.toUpperCase() : role[0];
  account.innerHTML = '<div class="account-user"><span class="avatar" aria-hidden="true">' + escape(avatar) +
    '</span><span><strong>' + escape(name) + '</strong><small>' + role + '</small></span></div><button class="quiet">Sign out</button>';
  const button = account.querySelector('button');
  button.addEventListener('click', task(button, async () => {
    await api('/logout', {});
    state.settings = null;
    state.assessment = null;
    await start();
    main.focus();
  }));
}

async function start() {
  state.session = await api('/session');
  if (!state.session.principal) { renderAccount(); signIn(); return; }
  state.settings = await api('/settings');
  renderAccount();
  if (location.pathname === '/policy') await policies();
  else if (location.pathname === '/review') await queue();
  else if (location.pathname === '/applications/new') newApplication();
  else if (location.pathname.startsWith('/applications/')) await detail(location.pathname.split('/').pop());
  else await applications();
}
start().catch(error => setPage('<section class="card"><h1>Workspace unavailable</h1><p class="error">' + escape(error.message) + '</p></section>'));
