import { signal } from '@angular/core';
import type { AuthUser } from './auth.model';
import { isStaleRequest } from './is-stale-request';

describe('isStaleRequest', () => {
  const request = { revision: 3, epoch: 2, userId: 7 };
  const customer: AuthUser = {
    userId: 7,
    email: 'sam@example.com',
    firstName: 'Sam',
    lastName: 'Lee',
    role: 'CUSTOMER',
  };

  it.each([
    ['current response', 3, true, 2, customer, false],
    ['superseded request', 4, true, 2, customer, true],
    ['signed out', 3, false, 2, customer, true],
    ['new login for the same account', 3, true, 3, customer, true],
    ['different account', 3, true, 2, { ...customer, userId: 8 }, true],
    ['missing account', 3, true, 2, null, true],
  ] as const)('%s', (_, revision, authenticated, epoch, user, expected) => {
    const auth = {
      isAuthenticated: signal(authenticated),
      sessionEpoch: signal(epoch),
      user: signal<AuthUser | null>(user),
    };
    expect(isStaleRequest(request, revision, auth)).toBe(expected);
  });
});
