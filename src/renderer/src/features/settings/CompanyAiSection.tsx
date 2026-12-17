import { useEffect, useState } from 'react'
import { Building2, ExternalLink } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { ctl } from '../../ui/ctl'
import { LazyInput } from '../../ui/LazyText'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { CloudflareConnectError } from './CloudflareConnect'
import { useAdminSettings } from './settings-visibility'

const BUTTON =
  'no-drag cl-focus mt-2 flex w-fit items-center rounded-[10px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-2 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08]'
const NOTE = 'mt-2 text-[12px] text-[color:var(--cl-muted-foreground)]'

/** One sentence on the company AI access (Cloudflare) for people who are not administrators. */
export function companyAiStatus(settings: PublicSettings): string {
  if (settings.provider !== 'cloudflare') return 'Not in use. Métis answers with the provider you chose above.'
  if (settings.hasKeys.cloudflare) return 'Connected. Métis uses the AI access your company provides.'
  if (settings.embeddedCloudflareKeyAvailable)
    return 'Not connected. The access that came with Métis was removed from this device.'
  return 'Not connected. Ask your IT team, or add your own AI key above.'
}

/**
 * AI Models, company AI (specs/006-settings-focus, D-3). Everyone sees the status and, when the key that shipped with
 * Métis was removed, Restore. The Cloudflare gateway card (browser log-in, account id, gateway id) is for
 * administrators: only Nova-3 cloud speech uses the ids, and release builds carry the key already.
 */
export function CompanyAiSection({
  settings,
  patch,
  locked,
  onConnect,
  connectError
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  locked: boolean
  onConnect: () => void
  connectError: string | null
}): JSX.Element {
  const admin = useAdminSettings()
  const [restoreMsg, setRestoreMsg] = useState<string | null>(null)
  useEffect(() => setRestoreMsg(null), [settings.provider])

  // MQA-261: the key this build shipped with, put back. Offered only when the bundle exists AND no key
  // is stored, so restoring never overwrites a key the user chose.
  const canRestoreEmbedded =
    settings.provider === 'cloudflare' && settings.embeddedCloudflareKeyAvailable && !settings.hasKeys.cloudflare
  const onRestoreEmbedded = async (): Promise<void> => {
    setRestoreMsg(null)
    const res = await window.toto.restoreEmbeddedCloudflareKey()
    if (!res.ok) {
      setRestoreMsg(res.error || 'Could not restore the key that shipped with this build.')
      return
    }
    setRestoreMsg('Restored. Cloudflare is ready again.')
    await patch({ provider: 'cloudflare' })
  }
  const restored = restoreMsg && <div className="mt-2 text-[12px] text-[color:var(--cl-foreground)]">{restoreMsg}</div>

  if (!admin) {
    return (
      <Section title="Company AI" icon={Building2}>
        <p role="status" className="m-0 text-[12px] text-[color:var(--cl-foreground)]">
          {companyAiStatus(settings)}
        </p>
        {canRestoreEmbedded ? (
          <button type="button" onClick={() => void onRestoreEmbedded()} className={BUTTON}>
            Restore company AI
          </button>
        ) : null}
        {restored}
      </Section>
    )
  }

  return (
    <Section title="Cloudflare · AI Gateway" icon={ExternalLink}>
      <p className="m-0 mb-2 text-[12px] text-[color:var(--cl-foreground)]">Company AI: {companyAiStatus(settings)}</p>
      <button
        type="button"
        data-cf-aig-connect
        disabled={locked}
        onClick={() => onConnect()}
        className="no-drag cl-focus flex items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
      >
        <ExternalLink size={13} />
        Log in to Cloudflare
      </button>
      <p className="mt-2 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
        Finish in your default browser. Métis then uses your organization&apos;s keys.
      </p>
      <CloudflareConnectError message={connectError} />
      {canRestoreEmbedded ? (
        <>
          <button
            type="button"
            onClick={() => void onRestoreEmbedded()}
            title="Put back the Cloudflare key that shipped with Metis"
            className={BUTTON}
          >
            Restore shipped key
          </button>
          <div className={NOTE}>
            Metis shipped with a Cloudflare key. Restore it to keep Cloudflare answering, or add another provider&apos;s
            API key above.
          </div>
        </>
      ) : settings.embeddedCloudflareKeyAvailable ? (
        <div className={NOTE}>
          This key came with Metis rather than from you, so you have no copy of it. You can put it back from this card
          afterwards.
        </div>
      ) : null}
      {restored}
      <div className="mt-3 flex flex-col gap-2 border-t border-[var(--cl-input)] pt-3">
        <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Only Nova-3 cloud speech uses the account id and gateway id. It also needs a Cloudflare account API token. A
          blank gateway id uses the default.
        </p>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
          Cloudflare account id
          <ManagedChip keys={settings.managedKeys} k="cloudflareAccountId" />
          <LazyInput
            value={settings.cloudflareAccountId ?? ''}
            disabled={settings.managedKeys.includes('cloudflareAccountId')}
            onCommit={(v) => patch({ cloudflareAccountId: v.trim() })}
            placeholder="32 hex characters"
            aria-label="Cloudflare account id"
            className={['w-full', ctl, settings.managedKeys.includes('cloudflareAccountId') ? 'opacity-60' : ''].join(
              ' '
            )}
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
          CF AI Gateway id
          <ManagedChip keys={settings.managedKeys} k="cfAiGatewayId" />
          <LazyInput
            value={settings.cfAiGatewayId ?? ''}
            disabled={settings.managedKeys.includes('cfAiGatewayId')}
            onCommit={(v) => patch({ cfAiGatewayId: v.trim() })}
            placeholder="default"
            aria-label="CF AI Gateway id"
            className={['w-full', ctl, settings.managedKeys.includes('cfAiGatewayId') ? 'opacity-60' : ''].join(' ')}
          />
        </label>
        <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
          Account-scoped base URL (.../accounts/&lt;id&gt;/ai/v1) also works; when the Worker proxy URL has no account
          path, set the account id here.
        </p>
      </div>
    </Section>
  )
}
