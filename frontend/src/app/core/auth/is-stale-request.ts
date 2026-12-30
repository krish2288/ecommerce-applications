import type { AuthStore } from './auth.store';

/** A response belongs to both the latest request for this view and the session that started it. */
export function isStaleRequest(
  request: { revision: number; epoch: number; userId: number },
  currentRevision: number,
  auth: Pick<AuthStore, 'isAuthenticated' | 'sessionEpoch' | 'user'>,
): boolean {
  return (
    request.revision !== currentRevision ||
    !auth.isAuthenticated() ||
    auth.sessionEpoch() !== request.epoch ||
    auth.user()?.userId !== request.userId
  );
}
