import { useState } from 'react'
import { AlertCircle } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { providerLimitLabel } from './ai-section-labels'

type LimitRow = NonNullable<PublicSettings['unhealthyProviders']>[number]

/** The provider's row in the one limit record (settings.unhealthyProviders), the same list Backups & limits shows. */
export function limitRowFor(rows: PublicSettings['unhealthyProviders'], id: string): LimitRow | null {
  return rows?.find((u) => u.provider === id) ?? null
}

/** A provider card's limit status: the same phrase Backups & limits uses, with the reset time. When a re-check is
 *  offered, "Check again" runs the zero-token session check and lifts the limit if the CLI is usable again. */
export function ProviderLimitLine({
  row,
  onCheckAgain
}: {
  row: LimitRow | null
  onCheckAgain?: () => Promise<unknown>
}): JSX.Element | null {
  const [checking, setChecking] = useState(false)
  if (!row) return null
  return (
    <div
      data-provider-limit={row.reason}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[color:var(--cl-muted-foreground)]"
    >
      <AlertCircle size={13} className="shrink-0" />
      <span>{providerLimitLabel(row)}</span>
      {onCheckAgain && (
        <button
          type="button"
          disabled={checking}
          onClick={() => {
            setChecking(true)
            void onCheckAgain()
              .catch(() => undefined)
              .finally(() => setChecking(false))
          }}
          className="no-drag cl-focus rounded-md px-1.5 py-0.5 font-medium text-[color:var(--cl-foreground)] underline-offset-2 hover:underline disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
      )}
    </div>
  )
}
