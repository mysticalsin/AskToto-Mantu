/** Marks what no model or human has confirmed: only the keyword draft of a meeting supports it. */
export function UnconfirmedTag() {
  return (
    <span
      className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200"
      title="From a keyword draft of a meeting not yet read by an AI model."
    >
      Unconfirmed
    </span>
  )
}
