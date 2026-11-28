import React, { Component, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import 'streamdown/styles.css'
import './styles.css'
import { App } from './App'
import { LinkFailureNotice } from './components/LinkFailureNotice'
import { useAutoResize } from './state'
import { crashReport } from './lib/crash-context'
import { createCrashReportLimiter, createReloadBudget, installGlobalCrashHandlers } from './lib/renderer-crash-guard'
import { installVoiceTurnCapture } from './lib/voice-turn-capture'
import { openClickedLink } from './lib/clicked-link'

/**
 * The boundary's fallback replaces the ENTIRE App tree — including App's useAutoResize instance, the
 * only thing that sizes the transparent window. Without its own size reporting, this card renders
 * clipped inside whatever geometry the crash happened in: a crash while minimized left it inside the
 * ~170px control-pill window, showing an unreadable "Métis hit" sliver with the Reload button entirely
 * off-window. Claim a usable window instead: restore the full bar width (idempotent when not
 * minimized) and report the card's own height via the same hook App uses.
 */
function CrashCard({ message, onReload }: { message: string; onReload: () => void }): JSX.Element {
  const setRoot = useAutoResize()
  useEffect(() => {
    // Guarded: if the preload bridge itself is what broke, sizing is unfixable — still show the card.
    try {
      void window.toto.minimize(false)
    } catch {
      /* ignore */
    }
  }, [])
  return (
    // p-1.5 (not m-1.5 on the card): useAutoResize measures THIS element's rect, and a child margin
    // collapses out of it and gets clipped — padding is included. Same pattern as App's root.
    <div ref={setRoot} className="p-1.5">
      <div className="glass-strong flex flex-col items-center gap-3 rounded-2xl p-6 text-center">
        <div className="font-ui text-[14px] font-semibold text-[color:var(--color-ink)]">Métis hit a snag</div>
        <div className="max-w-[420px] text-[12px] text-[color:var(--color-ink-2)]">
          {message || 'Something went wrong rendering the overlay.'}
        </div>
        <button
          type="button"
          onClick={onReload}
          className="no-drag focus-ring rounded-xl bg-[var(--color-accent)] px-4 py-2 text-[13px] font-medium text-white hover:brightness-110"
        >
          Reload
        </button>
      </div>
    </div>
  )
}

/** Stops a render throw from white-screening the always-on overlay; offers a one-click recover. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  // A remount re-renders the same state, so a deterministic throw would loop on Reload; the third remount
  // inside a minute becomes a real renderer reload (D10-8).
  private readonly reloadBudget = createReloadBudget()
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }
  // Surface the real fault: the on-screen card only shows error.message, but the stack + the React
  // component stack (which component threw) are what actually pin a render crash. console.error is
  // forwarded to the main-process log when ASKTOTO_DEBUG_RENDERER is set (devtools-open diagnosis), and
  // reportCrash persists the same detail to a crash-*.log unconditionally, so a field report survives
  // without that flag or the renderer devtools open.
  componentDidCatch(error: Error, info: { componentStack?: string | null }): void {
    // eslint-disable-next-line no-console
    console.error(
      '[error-boundary]',
      error?.message,
      '\nstack:',
      error?.stack,
      '\ncomponentStack:',
      info?.componentStack
    )
    try {
      // .catch, not just the surrounding try: window.toto.reportCrash returns a promise (ipcRenderer.invoke) —
      // a rejection (e.g. the main handler itself throwing) surfaces as an unhandled rejection, not a sync throw.
      void window.toto.reportCrash(crashReport(error, info?.componentStack)).catch(() => {})
    } catch {
      /* preload bridge itself may be what broke — still show the card */
    }
  }
  private reload(): void {
    if (this.reloadBudget() === 'reload') window.location.reload()
    else this.setState({ error: null })
  }
  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return <CrashCard message={this.state.error.message} onReload={() => this.reload()} />
  }
}

// Errors outside React's render path (event handlers, timers, rejected IPC promises) never reach the
// boundary. Report them to main, rate-limited, without replacing a working overlay with a crash card.
installGlobalCrashHandlers(
  window,
  (report) => void window.toto.reportCrash(report).catch(() => {}),
  createCrashReportLimiter()
)

// Voice actions: headless, opens nothing until main pushes a hold-to-talk turn. A missing bridge never blocks boot.
try {
  installVoiceTurnCapture()
} catch {
  /* voice actions are optional */
}

// A plain click on a link does not leave this window. Hand the address to the opener main already trusts.
document.addEventListener('click', openClickedLink)

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
      <LinkFailureNotice />
    </ErrorBoundary>
  </React.StrictMode>
)
