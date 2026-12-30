import { useCallback, useEffect, useState } from 'react'
import { Building2, ExternalLink, KeyRound, RefreshCw, Save, Sparkles, Trash2, Users } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { MonidMeetingPrepResult, MonidSecondBrainSyncResult, MonidStatus } from '@shared/monid-prep'
import { safeHref } from '@shared/safe-url'
import { unreportedPatch } from '../../lib/report-settings-patch'
import { ipcErrorMessage } from '../../lib/save-failure'
import { ManagedNote } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'

/** What is known of the stored key. */
export function monidKeyLine(status: Pick<MonidStatus, 'configured' | 'error'> | null): string {
  if (status?.configured !== true) return 'Monid API key not set'
  if (!status.error) return 'Monid connected'
  return status.error.includes('rejected') ? 'Monid key rejected' : 'Monid key saved, not checked'
}

export function MonidPrepSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void | Promise<PublicSettings>
}): JSX.Element {
  const api = typeof window !== 'undefined' ? window.toto?.liveCoach?.monidPrep : undefined
  const [status, setStatus] = useState<MonidStatus | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [savingKey, setSavingKey] = useState(false)
  // Why the last save or removal did not happen. Kept apart from the status, which is about the stored key.
  const [keyError, setKeyError] = useState<string | null>(null)
  const [vaultFolder, setVaultFolder] = useState(settings.monidVaultSyncFolder ?? '')
  const [pathSaved, setPathSaved] = useState(false)
  const [pathError, setPathError] = useState<string | null>(null)

  const [testName, setTestName] = useState('')
  const [testCompany, setTestCompany] = useState('')
  const [testEmail, setTestEmail] = useState('')
  const [testLinkedin, setTestLinkedin] = useState('')
  const [testing, setTesting] = useState(false)
  const [prepResult, setPrepResult] = useState<MonidMeetingPrepResult | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncResult, setSyncResult] = useState<MonidSecondBrainSyncResult | null>(null)

  useEffect(() => {
    setVaultFolder(settings.monidVaultSyncFolder ?? '')
  }, [settings.monidVaultSyncFolder])

  const loadStatus = useCallback(async (): Promise<void> => {
    if (!api) return
    const next = await api.status().catch(() => null)
    if (!next) return
    setStatus(next)
    setKeyError(null)
  }, [api])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const onSaveKey = async (): Promise<void> => {
    const trimmed = apiKeyInput.trim()
    if (!api || trimmed.length < 8 || savingKey) return
    setSavingKey(true)
    setKeyError(null)
    try {
      const next = await api.saveKey(trimmed)
      if (next.notSaved) {
        // The typed key stays in the field, and the line above keeps speaking of the stored one.
        setKeyError(`${next.error} The new key was not saved.`)
        setStatus((prev) => prev ?? { ...next, error: undefined })
        return
      }
      setStatus(next)
      if (next.configured) setApiKeyInput('')
    } catch (err) {
      setKeyError(err instanceof Error && err.message ? err.message : 'Could not save Monid API key.')
    } finally {
      setSavingKey(false)
    }
  }

  const onClearKey = async (): Promise<void> => {
    if (!api || savingKey) return
    setSavingKey(true)
    setKeyError(null)
    try {
      await api.clearKey()
      await loadStatus()
    } catch (err) {
      setKeyError(err instanceof Error && err.message ? err.message : 'Could not remove Monid API key.')
    } finally {
      setSavingKey(false)
    }
  }

  const onRunLookup = async (): Promise<void> => {
    if (!api || testName.trim().length < 2 || testing) return
    setTesting(true)
    setPrepResult(null)
    setSyncResult(null)
    try {
      const res = await api.enrichPerson({
        name: testName.trim(),
        ...(testEmail.trim() ? { email: testEmail.trim() } : {}),
        ...(testCompany.trim() ? { company: testCompany.trim() } : {}),
        ...(testLinkedin.trim() ? { linkedinUrl: testLinkedin.trim() } : {})
      })
      setPrepResult(res)
      void loadStatus()
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'Lookup failed. Try again.'
      setPrepResult({
        ok: false,
        subject: testName.trim(),
        generatedAtIso: new Date().toISOString(),
        company: null,
        people: [],
        estimatedCostUsd: 0,
        error: msg
      })
    } finally {
      setTesting(false)
    }
  }

  const onSyncBrain = async (): Promise<void> => {
    if (!api || !prepResult || !prepResult.ok || syncing) return
    setSyncing(true)
    try {
      setSyncResult(await api.syncSecondBrain(prepResult))
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : 'Could not save to Brain.'
      setSyncResult({
        ok: false,
        foundationPeoplePaths: [],
        vaultNotePath: null,
        error: msg
      })
    } finally {
      setSyncing(false)
    }
  }

  const configured = status?.configured === true

  return (
    <Section
      title="Meeting Prep 360 (Monid.ai)"
      desc="Pull LinkedIn attendee snapshots, company tech stacks, and recent posts before external meetings and feed your Second Brain."
      notice="privacy"
      icon={Sparkles}
    >
      <div className="flex flex-col gap-3 px-1 pt-2" data-monid-prep-section>
        {/* Connection status + wallet */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color:var(--cl-border)] px-3 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <KeyRound size={13} className="text-[color:var(--cl-muted-foreground)]" aria-hidden="true" />
            <span className="font-medium text-[color:var(--cl-foreground)]">{monidKeyLine(status)}</span>
            {status?.workspaceName && (
              <span className="text-[color:var(--cl-muted-foreground)]">({status.workspaceName})</span>
            )}
            {status?.balanceUsd != null && (
              <span className="rounded-full border border-[var(--cl-primary)]/35 bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)] tabular-nums">
                Balance ${status.balanceUsd.toFixed(4)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {configured && (
              <button
                type="button"
                onClick={() => void loadStatus()}
                aria-label="Refresh Monid balance"
                className="no-drag cl-focus inline-flex items-center gap-1 rounded-full border border-[color:var(--cl-border)] px-2 py-0.5 text-[11px] text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)]"
              >
                <RefreshCw size={11} aria-hidden="true" /> Refresh
              </button>
            )}
            {configured && (
              <button
                type="button"
                onClick={() => void onClearKey()}
                disabled={savingKey}
                className="no-drag cl-focus inline-flex items-center gap-1 rounded-full border border-[color:var(--cl-border)] px-2 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
              >
                <Trash2 size={11} aria-hidden="true" /> Remove
              </button>
            )}
          </div>
        </div>

        {/* Key input */}
        <div className="flex gap-2">
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => {
              setApiKeyInput(e.target.value)
              setKeyError(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !savingKey && apiKeyInput.trim().length >= 8) {
                e.preventDefault()
                void onSaveKey()
              }
            }}
            placeholder={configured ? 'Paste a new Monid key to replace...' : 'Paste Monid API key (monid_live_...)'}
            aria-label="Monid API key"
            className="no-drag cl-focus min-w-0 flex-1 rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)]"
          />
          <button
            type="button"
            onClick={() => void onSaveKey()}
            disabled={savingKey || apiKeyInput.trim().length < 8}
            className="no-drag cl-focus rounded-full border border-[color:var(--cl-border)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
          >
            {savingKey ? 'Checking...' : 'Save key'}
          </button>
        </div>

        {(keyError ?? status?.error) && (
          <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{keyError ?? status?.error}</p>
        )}

        {/* Toggles */}
        <ToggleRow
          label="Enrich external pre-meeting recaps automatically"
          ariaLabel="Enrich external pre-meeting recaps automatically via Monid"
          on={settings.monidPrepEnabled === true}
          onChange={(on) => void Promise.resolve(patch({ monidPrepEnabled: on })).catch(() => undefined)}
          disabled={!configured || settings.managedKeys.includes('monidPrepEnabled')}
          managedChip={settings.managedKeys.includes('monidPrepEnabled')}
        />
        <ToggleRow
          label="Feed Second Brain automatically after enrichment"
          ariaLabel="Feed Second Brain automatically after Monid enrichment"
          on={settings.monidAutoSecondBrain === true}
          onChange={(on) => void Promise.resolve(patch({ monidAutoSecondBrain: on })).catch(() => undefined)}
          disabled={!configured || settings.managedKeys.includes('monidAutoSecondBrain')}
          managedChip={settings.managedKeys.includes('monidAutoSecondBrain')}
        />

        {/* Optional Obsidian vault path */}
        <div className="flex flex-col gap-1">
          <label htmlFor="monid-vault-folder" className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
            Obsidian Second Brain vault folder (optional)
          </label>
          <ManagedNote locked={settings.managedKeys.includes('monidVaultSyncFolder')} />
          <div className="flex gap-2">
            <input
              id="monid-vault-folder"
              value={vaultFolder}
              onChange={(e) => {
                setVaultFolder(e.target.value)
                setPathError(null)
              }}
              disabled={settings.managedKeys.includes('monidVaultSyncFolder')}
              placeholder="/path/to/AI Second Brain"
              className="no-drag cl-focus min-w-0 flex-1 rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)] disabled:opacity-50"
            />
            <button
              type="button"
              disabled={settings.managedKeys.includes('monidVaultSyncFolder')}
              onClick={async () => {
                setPathError(null)
                try {
                  // Main refuses a folder that is not there. The reason belongs beside this field.
                  await unreportedPatch(patch)({ monidVaultSyncFolder: vaultFolder.trim() })
                  setPathSaved(true)
                  window.setTimeout(() => setPathSaved(false), 2500)
                } catch (err) {
                  setPathSaved(false)
                  setPathError(ipcErrorMessage(err, 'Métis could not save that path.'))
                }
              }}
              className="no-drag cl-focus rounded-full border border-[color:var(--cl-border)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
            >
              {pathSaved ? 'Path saved' : 'Save path'}
            </button>
          </div>
          {pathError && (
            <p role="alert" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
              {pathError}
            </p>
          )}
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            Writes dated work-context snapshots to 00_Inbox/from-metis/meeting-prep/ without overwriting existing notes.
          </p>
        </div>

        {/* Live 360 Lookup tester */}
        <div className="flex flex-col gap-2 border-t border-[color:var(--cl-border)] pt-3" data-monid-prep-test>
          <div className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
            Test 360 attendee and company lookup
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={testName}
              onChange={(e) => setTestName(e.target.value)}
              placeholder="Full name (e.g. Satya Nadella)"
              aria-label="Attendee full name"
              className="no-drag cl-focus rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)]"
            />
            <input
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder="Work email (optional)"
              aria-label="Attendee work email"
              className="no-drag cl-focus rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)]"
            />
            <input
              value={testCompany}
              onChange={(e) => setTestCompany(e.target.value)}
              placeholder="Company name (optional)"
              aria-label="Company name"
              className="no-drag cl-focus rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)]"
            />
            <input
              value={testLinkedin}
              onChange={(e) => setTestLinkedin(e.target.value)}
              placeholder="LinkedIn URL or handle (optional)"
              aria-label="LinkedIn profile URL"
              className="no-drag cl-focus rounded-md border border-[color:var(--cl-border)] bg-transparent px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)]"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onRunLookup()}
              disabled={!configured || testing || testName.trim().length < 2}
              className="no-drag cl-focus rounded-full border border-[color:var(--cl-border)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
            >
              {testing ? 'Enriching...' : 'Run 360 lookup'}
            </button>
            {prepResult?.ok && (
              <button
                type="button"
                onClick={() => void onSyncBrain()}
                disabled={syncing}
                className="no-drag cl-focus inline-flex items-center gap-1 rounded-full border border-[color:var(--cl-border)] px-3 py-1 text-[12px] font-medium text-[color:var(--cl-foreground)] hover:bg-[color:var(--cl-muted)] disabled:opacity-50"
              >
                <Save size={12} aria-hidden="true" />
                {syncing ? 'Saving...' : syncResult?.ok ? 'Saved to Second Brain' : 'Save to Second Brain'}
              </button>
            )}
          </div>

          {prepResult && !prepResult.ok && (
            <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">
              {prepResult.error ?? 'Lookup returned no data.'}
            </p>
          )}

          {prepResult &&
            (prepResult.ok || prepResult.people.some((p) => p.sources.length > 0) || prepResult.company) && (
              <div className="flex flex-col gap-2 rounded-lg border border-[color:var(--cl-border)] p-3 text-[12px]">
                {prepResult.people.map((person, idx) => {
                  const liHref = person.linkedinUrl ? safeHref(person.linkedinUrl) : null
                  return (
                    <div key={`${person.name}-${idx}`} className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Users size={12} aria-hidden="true" />
                        <span className="font-semibold text-[color:var(--cl-foreground)]">{person.name}</span>
                        {person.seniority && (
                          <span className="rounded-full border border-[var(--cl-primary)]/35 bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]">
                            {person.seniority}
                          </span>
                        )}
                        {liHref && (
                          <a
                            href={liHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)] hover:underline"
                          >
                            LinkedIn <ExternalLink size={10} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      {person.headline && <p className="text-[color:var(--cl-muted-foreground)]">{person.headline}</p>}
                      {person.pastRoles.length > 0 && (
                        <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                          Previously:{' '}
                          {person.pastRoles
                            .slice(0, 2)
                            .map((r) => `${r.title} at ${r.company}`)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                  )
                })}

                {prepResult.company &&
                  (() => {
                    const compLiHref = prepResult.company.linkedinUrl ? safeHref(prepResult.company.linkedinUrl) : null
                    const sizeText =
                      prepResult.company.employeeCount != null
                        ? `${prepResult.company.employeeCount.toLocaleString('en-US')} employees`
                        : prepResult.company.companySize
                    return (
                      <div className="flex flex-col gap-1 border-t border-[color:var(--cl-border)] pt-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Building2 size={12} aria-hidden="true" />
                          <span className="font-semibold text-[color:var(--cl-foreground)]">
                            {prepResult.company.name}
                          </span>
                          {prepResult.company.industry && (
                            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                              {prepResult.company.industry}
                            </span>
                          )}
                          {sizeText && (
                            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">· {sizeText}</span>
                          )}
                          {prepResult.company.headquarters && (
                            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                              · {prepResult.company.headquarters}
                            </span>
                          )}
                          {compLiHref && (
                            <a
                              href={compLiHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)] hover:underline"
                            >
                              LinkedIn <ExternalLink size={10} aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        {prepResult.company.techStack.length > 0 && (
                          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                            Tech stack: {prepResult.company.techStack.slice(0, 8).join(', ')}
                          </p>
                        )}
                        {prepResult.company.recentPosts[0] && (
                          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                            Latest post: {prepResult.company.recentPosts[0].text}
                          </p>
                        )}
                      </div>
                    )
                  })()}

                <div className="text-[11px] text-[color:var(--cl-muted-foreground)] tabular-nums">
                  Cost: ${prepResult.estimatedCostUsd.toFixed(4)}
                </div>
              </div>
            )}

          {syncResult && (
            <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              {syncResult.ok
                ? (() => {
                    const details = [
                      syncResult.foundationPeoplePaths.length > 0
                        ? `${syncResult.foundationPeoplePaths.length} Brain profile${syncResult.foundationPeoplePaths.length === 1 ? '' : 's'}`
                        : '',
                      syncResult.vaultNotePath ? 'Obsidian vault note' : ''
                    ].filter(Boolean)
                    return details.length > 0 ? `Saved to Second Brain (${details.join(' + ')}).` : 'Saved to Brain.'
                  })()
                : (syncResult.error ?? 'Second Brain sync skipped.')}
            </p>
          )}
        </div>
      </div>
    </Section>
  )
}
