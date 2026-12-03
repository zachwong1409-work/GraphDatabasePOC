export const baselineDate = '2025-01-01T00:00:00.000Z';
export const priorDate = '2025-02-01T00:00:00.000Z';
export const replayDate = '2025-03-01T00:00:00.000Z';
export const lateDate = '2025-04-01T00:00:00.000Z';

export const defaults = {
  lender: 'Demo Lender', product: 'Vehicle instalment loan', currency: 'MYR',
  minIncome: 2500, maxDsr: 0.45, maxLtv: 0.90, apr: 0.06, maxTerm: 84
};

const standard = {
  income: 6500, commitments: 850, vehicleValue: 59000, downPayment: 12000, term: 60,
  dealer: 'outlet-north'
};

export const scenarios = {
  clean: { label: 'Clean application', expected: 'Approve', name: 'Jamie Vale', mobile: '0100001001' },
  affordability: { label: 'Over affordability limit', expected: 'Decline', name: 'Morgan Reed', commitments: 2600 },
  dealer: { label: 'Shared dealer office', expected: 'Approve', name: 'Alex Rowan', office: '0300002001' },
  chain: { label: 'Confirmed fraud chain', expected: 'Refer for review', name: 'Casey Ellis', mobile: '0100003001' },
  late: { label: 'Confirmation after assessment', expected: 'Approve at original cutoff', name: 'Taylor Finley', mobile: '0100004001' },
  missing: { label: 'Missing information', expected: 'Needs information', name: 'Riley Brook', income: null, term: null },
  outage: { label: 'Graph outage and recovery', expected: 'Assessment pending → Approve on retry', name: 'Sam Ash', mobile: '0100005001' }
};

export function scenarioSnapshot(key) {
  const { label, expected, ...values } = scenarios[key];
  return { ...standard, identity: 'scenario-' + key, ...values };
}

export const outlets = {
  'outlet-north': 'Northside Motors',
  'outlet-east': 'Eastbank Auto'
};

export const priorApps = [
  { id: 'fixture-office', name: 'Jordan Blake', identity: 'office-prior', office: '0300002001' },
  { id: 'fixture-chain', name: 'Drew Moss', identity: 'chain-prior', mobile: '0100003001', referee: '0100003002' },
  { id: 'fixture-late', name: 'Robin Quinn', identity: 'late-prior', mobile: '0100004001', referee: '0100004002' }
].map(app => ({ ...app, dealer: 'outlet-north' }));

export const fraudCases = [
  { id: 'case-confirmed', label: 'Case FC-101', contact: '0100003002', confirmedAt: '2025-02-15T00:00:00.000Z' },
  { id: 'case-late', label: 'Case FC-102', contact: '0100004002', confirmedAt: lateDate }
];
