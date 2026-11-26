// Shared style tokens and formatters of the opportunity views (kept out of parts.tsx so that file only exports components).
export const card = 'rounded-xl border border-[var(--color-mantu-border)] bg-[var(--color-mantu-surface)] p-5'

export const pct = (v: number | null): string => (v === null ? '\u2014' : `${Math.round(v * 100)}%`)
