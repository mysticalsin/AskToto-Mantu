/**
 * Coach page sign-out (T1131-039). The page calls this with its `useAsk().clear`, feed setter, and
 * hover shut. The function itself lives in shared so main's session revoke and the page agree.
 */
export { applyCoachSignOut } from '@shared/coach-session'
export type { CoachSignOutEffects } from '@shared/coach-session'
