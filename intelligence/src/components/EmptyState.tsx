import type { ReactNode } from 'react'

/**
 * The page a view shows before the brain has anything to show: its own heading, what is missing, how
 * records get here, and the one thing to do about it. The standfirst stays on the props so each call
 * site names its view, and is drawn only when there is no headline or body.
 */
interface Props {
  /** The view's own h1 — identical to the populated state, so the page never loses its identity. */
  title: string
  /** The view's standfirst, also identical to the populated state. */
  standfirst: string
  /** What is missing, in the user's words. */
  headline: string
  /** How records get here. Specific to this product, never generic encouragement. */
  body: string
  action?: ReactNode
}

export function EmptyState({ title, standfirst, headline, body, action }: Props) {
  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">{title}</h1>
      <p className="mt-2 text-sm text-white/80" role="status">
        {headline || body || standfirst}
      </p>
      {headline && body && <p className="mt-2 max-w-2xl text-sm text-white/60">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
