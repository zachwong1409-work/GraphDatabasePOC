import { randomBytes } from 'node:crypto';
import { Problem } from './workflow.mjs';

const entitlements = {
  'Loan.View': ['read'],
  'Loan.Review': ['read', 'review']
};
const mockStaff = {
  viewer: { subject: 'mock-loan-viewer', role: 'Loan.View' },
  reviewer: { subject: 'mock-loan-reviewer', role: 'Loan.Review' }
};

// A provider must atomically consume a short-lived ticket and verify its issuer,
// audience, staff identity, role and workspace/application grant.
export function createIntegration({ enabled = false, provider = null } = {}) {
  if (enabled && typeof provider?.consume !== 'function') throw new Error('An identity provider is required');
  return {
    enabled,
    mock: enabled && provider instanceof MockIdentityProvider ? provider : null,
    async launch(ticket) {
      if (!enabled) throw new Problem(404, 'Integration is disabled');
      if (typeof ticket !== 'string' || !ticket || ticket.length > 8192) throw new Problem(401, 'Launch identity could not be verified');
      const claim = await provider.consume(ticket);
      if (!claim || typeof claim.subject !== 'string' || !/^[\w.@-]{1,150}$/.test(claim.subject) ||
          typeof claim.role !== 'string' || !Object.hasOwn(entitlements, claim.role) ||
          (claim.applicationId != null && (typeof claim.applicationId !== 'string' || !/^LA-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(claim.applicationId))) ||
          (!claim.applicationId && claim.workspace !== true)) {
        throw new Problem(401, 'Launch identity or application permission could not be verified');
      }
      return {
        subject: (provider instanceof MockIdentityProvider ? 'mock:' : 'ebuddy:') + claim.subject,
        permissions: entitlements[claim.role], scope: claim.applicationId ?? null, entry: 'integration'
      };
    }
  };
}

export class MockIdentityProvider {
  constructor() { this.tickets = new Map(); }

  issue(role, applicationId) {
    if (typeof role !== 'string' || !Object.hasOwn(mockStaff, role)) throw new Problem(400, 'Unknown mock staff role');
    const now = Date.now();
    for (const [key, value] of this.tickets) if (value.expires <= now) this.tickets.delete(key);
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(ticket, { ...mockStaff[role], applicationId, workspace: !applicationId, expires: now + 60_000 });
    return ticket;
  }

  async consume(ticket) {
    const claim = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return claim?.expires > Date.now() ? claim : null;
  }
}
