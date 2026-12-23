import { GRAPH_CAP } from '../lib/graphScope'

/** Shown beside a capped graph: the keyboard way to open one account's people and deals. */
export function AccountPicker({
  nodes,
  picked,
  onPick
}: {
  nodes: Array<{ id: string; type: string; label: string }>
  picked: string
  onPick: (accountSlug: string) => void
}) {
  if (nodes.length <= GRAPH_CAP) return null
  const accounts = nodes.filter((n) => n.type === 'account').sort((a, b) => a.label.localeCompare(b.label))
  return (
    <label className="block shrink-0 border-b border-[var(--color-mantu-border)] p-3 text-xs text-white/80">
      Accounts only. Pick one to see its people and deals.
      <select
        value={picked}
        onChange={(e) => onPick(e.target.value)}
        className="mt-1.5 w-full rounded-md border border-white/15 bg-[var(--color-mantu-surface-2)] px-2 py-1.5 text-sm text-white/95"
      >
        <option value="">All accounts</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id.replace(/^account:/, '')}>{a.label}</option>
        ))}
      </select>
    </label>
  )
}
