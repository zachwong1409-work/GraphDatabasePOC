// Case summaries and drafts. The default writer is a template that only restates the evidence already computed, so every
// claim in it can be traced to a score component, a policy check or a path in the graph. A language model can be plugged in
// through `generate`, but its text is accepted only if every identifier and number in it appears in the facts; otherwise the
// template is used. The applicant-facing letter never mentions fraud links (tipping-off and fairness).
import { createHash } from 'node:crypto';
import { REVIEW_AT } from './decision.mjs';

const money = n => 'MYR ' + Math.round(n).toLocaleString('en-MY');
export const sha = s => createHash('sha256').update(s).digest('hex');
const STRONG = new Set(['Device', 'Phone', 'BankAccount']);

// Everything a writer is allowed to say, taken from the assessed application and nothing else.
export function factsFor(app, today) {
  const best = today.fraudPaths?.[0] ?? null, kinds = new Set((best?.path?.nodes ?? []).map(n => n.kind));
  return {
    id: app.id, name: app.name, amount: app.amount, term: app.term, submittedAt: app.submittedAt,
    recommended: today.decision.decision, ruleDecision: today.rules.decision, score: Math.round(today.score), reviewAt: today.reviewAt ?? REVIEW_AT,
    summary: today.decision.summary, parts: today.parts.map(p => ({ key: p.key, points: p.points, text: p.text })),
    failedChecks: today.rules.checks.filter(c => !c.ok).map(c => ({ name: c.name, value: c.value, limit: c.limit })),
    passedChecks: today.rules.checks.filter(c => c.ok).length, totalChecks: today.rules.checks.length,
    nearestFraud: best && { id: best.id, name: best.name, hops: best.hops, weak: best.weak },
    linkKinds: [...kinds].filter(k => k !== 'LoanApp'), strongLink: [...kinds].some(k => STRONG.has(k)),
    cluster: today.cluster, story: today.story
  };
}

export function suggestedChecks(f) {
  if (f.ruleDecision === 'decline') return ['Declined by credit policy. The graph is not needed.'];
  if (f.recommended !== 'refer') return ['No graph concerns. Proceed on credit policy.'];
  const k = new Set(f.linkKinds), out = [];
  if (k.has('Device')) out.push('Confirm the applicant owns the shared device (ask for a device or ID check).');
  if (k.has('Phone')) out.push('Call the applicant on a number you already hold to confirm the shared phone.');
  if (k.has('BankAccount')) out.push('Confirm the account holder matches the applicant (statement or micro-deposit).');
  if (!out.length && (k.has('Address') || k.has('Employer'))) out.push('Weak link only. Check whether the fraud case is a relative or colleague before declining.');
  if (f.parts.some(p => p.key === 'dense_ring')) out.push(`Review the ${f.cluster?.size ?? 'other'} linked applications together before releasing funds.`);
  if (f.parts.some(p => p.key === 'multi_fraud') || f.nearestFraud?.hops === 1) out.push('Hold disbursement until the checks above are done.');
  return out.length ? out : ['Review the linked applications.'];
}

function templateSummary(f) {
  const headline = f.summary;
  const findings = [];
  findings.push(`Credit policy: ${f.passedChecks} of ${f.totalChecks} checks passed${f.failedChecks.length ? ` (failed: ${f.failedChecks.map(c => `${c.name} ${c.value}, ${c.limit}`).join('; ')})` : ''}.`);
  findings.push(`Graph score ${f.score} of 100; applications at or above ${f.reviewAt} are referred.`);
  for (const p of f.parts) findings.push(`${p.points > 0 ? '+' : '−'}${Math.abs(p.points)} points: ${p.text}`);
  if (f.story) findings.push(`Route to confirmed fraud: ${f.story}.`);
  const checks = suggestedChecks(f);
  const internalNote = [
    `Case ${f.id}: ${f.name}, ${money(f.amount)} over ${f.term} months.`,
    `Credit policy: ${f.ruleDecision}. Recommendation after graph review: ${f.recommended} (score ${f.score}, refer at ${f.reviewAt}).`,
    ...f.parts.map(p => `- ${p.text} (${p.points > 0 ? '+' : '−'}${Math.abs(p.points)})`),
    f.story ? `Closest route to confirmed fraud: ${f.story}.` : 'No route to a confirmed fraud case was found.',
    'Suggested next steps:', ...checks.map(c => `- ${c}`)
  ].join('\n');
  let letter;
  if (f.ruleDecision === 'decline') letter = [
    `Dear ${f.name},`, '', 'Thank you for applying for vehicle financing with us. After reviewing your application against our lending criteria, we are unable to approve it at this time.',
    ...(f.failedChecks.length ? ['The main reasons relate to our standard affordability and eligibility criteria:', ...f.failedChecks.map(c => `- ${c.name}`)] : []),
    '', 'You are welcome to reapply if your circumstances change, or to contact us to discuss other options.', '', 'Yours sincerely,', 'Customer Credit Team'].join('\n');
  else if (f.recommended === 'refer') letter = [
    `Dear ${f.name},`, '', 'Thank you for applying for vehicle financing with us. Before we can make a decision we need to complete some additional verification.',
    'A member of our team will contact you shortly. To help us move quickly, please have your identity card, a recent proof of address and your latest payslip ready.', '',
    'Your application is still being considered.', '', 'Yours sincerely,', 'Customer Credit Team'].join('\n');
  else letter = [`Dear ${f.name},`, '', 'Thank you for applying for vehicle financing with us. We are pleased to confirm that your application has passed our initial review and will proceed to the next step.', '', 'Yours sincerely,', 'Customer Credit Team'].join('\n');
  return { headline, findings, checks, internalNote, applicantLetter: letter };
}

// Every application id, MYR amount, percentage and score that appears in `text` must come from the facts.
export function groundingCheck(text, f) {
  const allowed = new Set(), add = v => { for (const m of String(v).match(/[A-Z]{3,4}-[0-9A-Z]+|\d[\d,]*(?:\.\d+)?/g) ?? []) allowed.add(m.replace(/,/g, '')); };
  add(JSON.stringify(f)); add(money(f.amount)); add(f.score); add(f.reviewAt);
  const unsupported = [];
  for (const m of text.match(/[A-Z]{3,4}-[0-9A-Z]+|\d[\d,]*(?:\.\d+)?/g) ?? []) { const t = m.replace(/,/g, ''); if (!allowed.has(t)) unsupported.push(m); }
  return { ok: unsupported.length === 0, unsupported: [...new Set(unsupported)] };
}

export function buildPrompt(f) {
  return `Write a short internal case note for a loan officer. Use ONLY the JSON facts below. Do not add numbers, names or identifiers that are not in the facts. Do not speculate about intent.\n\nFACTS:\n${JSON.stringify(f)}`;
}

// generate: optional async (prompt) => text from an approved model. Falls back to the template if the text is not grounded.
export async function narrate(f, { generate = null } = {}) {
  const base = templateSummary(f);
  let provider = 'template', note = base.internalNote, grounding = groundingCheck(base.internalNote + '\n' + base.applicantLetter, f);
  if (generate) {
    try {
      const text = String(await generate(buildPrompt(f))).trim(), g = groundingCheck(text, f);
      if (g.ok && text.length > 40) { provider = 'model'; note = text; grounding = g; } else { provider = 'template (model output rejected)'; grounding = g; }
    } catch { provider = 'template (model unavailable)'; }
  }
  return { ...base, internalNote: note, provider, grounding, factsHash: sha(JSON.stringify(f)) };
}
