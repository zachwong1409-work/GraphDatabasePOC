import { defaults, outlets } from './fixtures.mjs';

export const moneyFields = ['income', 'commitments', 'vehicleValue', 'downPayment', 'term'];
const required = ['name', 'identity', 'dealer', ...moneyFields];

export function normalizeApplication(values) {
  const result = {};
  for (const key of ['name', 'identity', 'dealer']) {
    const value = values[key];
    if (value != null && (typeof value !== 'string' || value.trim().length > 100)) throw new Error('Invalid ' + key);
    result[key] = value?.trim() || null;
  }
  if (result.dealer && !Object.hasOwn(outlets, result.dealer)) throw new Error('Unknown dealer outlet');
  for (const key of moneyFields) {
    const value = values[key];
    const min = ['income', 'vehicleValue', 'term'].includes(key) ? 1 : 0;
    if (value != null && (!Number.isFinite(value) || value < min || value > 10_000_000 ||
        (key === 'term' && !Number.isInteger(value)))) throw new Error('Invalid ' + key);
    result[key] = value ?? null;
  }
  for (const key of ['mobile', 'office', 'referee']) {
    const value = values[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !/^0\d{9,10}$/.test(value)) throw new Error('Use a 10–11 digit synthetic contact starting with 0');
    result[key] = value;
  }
  return result;
}

export function normalizePolicy(values) {
  const result = {};
  for (const field of ['lender', 'product', 'currency']) {
    const value = values[field];
    if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new Error('Invalid ' + field);
    result[field] = value.trim();
  }
  if (!/^[A-Z]{3}$/.test(result.currency)) throw new Error('Use a three-letter currency code');
  const limits = { minIncome: [0, 10_000_000], maxDsr: [0, 1], maxLtv: [0, 1], apr: [0, 1], maxTerm: [1, 120] };
  for (const [field, [min, max]] of Object.entries(limits)) {
    const value = values[field];
    if (!Number.isFinite(value) || value < min || value > max ||
        (field === 'maxTerm' && !Number.isInteger(value))) throw new Error('Invalid ' + field);
    result[field] = value;
  }
  return result;
}

export const initialPolicy = normalizePolicy(defaults);

export function assessCredit(app, policy) {
  const missing = required.filter(key => app[key] == null);
  const checks = [{ id: 'required', label: 'Required information', passed: !missing.length, inputs: { missing } }];
  if (missing.length) return { recommendation: 'needs_information', reason: 'Required application details are missing.', checks };
  const { income, commitments, vehicleValue, downPayment, term } = app;
  const principal = Math.max(0, vehicleValue - downPayment);
  const monthlyRate = policy.apr / 12;
  const instalment = monthlyRate === 0 ? principal / term :
    principal * monthlyRate / -Math.expm1(-term * Math.log1p(monthlyRate));
  const dsr = (commitments + instalment) / income;
  const ltv = principal / vehicleValue;
  checks.push(
    { id: 'principal', label: 'Positive financing amount', passed: principal > 0, inputs: { vehicleValue, downPayment, principal } },
    { id: 'income', label: 'Minimum monthly income', passed: income >= policy.minIncome, inputs: { income, minimum: policy.minIncome } },
    { id: 'term', label: 'Maximum term', passed: term <= policy.maxTerm, inputs: { term, maximum: policy.maxTerm } },
    { id: 'ltv', label: 'Loan-to-value limit', passed: ltv <= policy.maxLtv, inputs: { principal, vehicleValue, ltv, maximum: policy.maxLtv } },
    { id: 'affordability', label: 'Debt-service ratio limit', passed: dsr <= policy.maxDsr, inputs: { income, commitments, instalment, dsr, maximum: policy.maxDsr, apr: policy.apr } }
  );
  const failed = checks.filter(check => !check.passed);
  return failed.length
    ? { recommendation: 'decline', reason: failed.map(check => check.label).join(', ') + ' failed.', checks }
    : { recommendation: 'eligible', reason: 'All lending policy checks passed.', checks };
}
