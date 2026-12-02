/**
 * The page a view shows before the brain has anything to show.
 * One heading and one sentence. Standfirst and body stay on the props so a call site can still
 * record how records arrive; they are not drawn as a second subtitle or a card.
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
}

export function EmptyState({ title, standfirst, headline, body }: Props) {
  const sentence = headline || body || standfirst
  return (
    <div className="mx-auto max-w-7xl px-6 py-8">
      <h1 className="text-2xl font-semibold text-white/95">{title}</h1>
      <p className="mt-2 text-sm text-white/70" role="status">
        {sentence}
      </p>
    </div>
  )
}
