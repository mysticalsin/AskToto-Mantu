/** Cancel of the interactive work-account sign-in, owned by main; kept out of ipc.ts so that file does not grow. */
export const AUTH_SIGN_IN_CANCEL_IPC = {
  /** Renderer to main: drop the browser sign-in main is waiting on. No payload, no reply. */
  cancel: 'auth:signIn:cancel'
} as const
