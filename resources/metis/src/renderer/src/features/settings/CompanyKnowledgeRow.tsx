import { useEffect, useRef, useState } from 'react'
import { Library } from 'lucide-react'
import type { BrainStructureView } from '@shared/brain-structure'
import { companyKnowledgeStatus } from './company-knowledge-copy'

type ListedTool = { allowed: boolean; researchable: boolean }
type ListedServer = { id: string; label: string; state: string; catalogId?: string; tools: ListedTool[] }

function listedTools(value: unknown): ListedTool[] {
  if (!Array.isArray(value)) return []
  const tools: ListedTool[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const tool = item as { allowed?: unknown; researchable?: unknown }
    tools.push({ allowed: tool.allowed === true, researchable: tool.researchable === true })
  }
  return tools
}

function canAsk(server: ListedServer): boolean {
  return server.tools.some((tool) => tool.allowed && tool.researchable)
}

const bindButton =
  'no-drag cl-focus w-fit rounded-[8px] border border-[var(--cl-input)] px-2 py-1 text-left text-[12px]'

function listedServers(value: unknown): ListedServer[] {
  if (!value || typeof value !== 'object') return []
  const rec = value as { ok?: unknown; servers?: unknown }
  if (rec.ok !== true || !Array.isArray(rec.servers)) return []
  const out: ListedServer[] = []
  for (const item of rec.servers) {
    if (!item || typeof item !== 'object') continue
    const server = item as {
      id?: unknown
      state?: unknown
      label?: unknown
      catalogId?: unknown
      tools?: unknown
    }
    if (typeof server.id !== 'string' || typeof server.state !== 'string') continue
    out.push({
      id: server.id,
      state: server.state,
      label: typeof server.label === 'string' ? server.label : '',
      tools: listedTools(server.tools),
      ...(typeof server.catalogId === 'string' && server.catalogId ? { catalogId: server.catalogId } : {})
    })
  }
  return out
}

/** A label the user typed. A web address is not shown on the row. */
function bindLabel(label: string): string {
  const text = label.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 40 || /https?:/i.test(text)) return 'Use as company knowledge'
  return `Use ${text} as company knowledge`
}

/**
 * Company knowledge on the Connections tab. The tab itself is owned elsewhere; this is only the row.
 * Main decides the status. Nothing here holds an address or a credential.
 */
export function CompanyKnowledgeRow(): JSX.Element {
  const [line, setLine] = useState('Off')
  const [servers, setServers] = useState<ListedServer[]>([])
  const binding = useRef(false)
  const epoch = useRef(0)
  const listGen = useRef(0)

  useEffect(() => {
    const read = window.toto.brainStructure
    const list = window.toto.customMcp?.list
    if (typeof read !== 'function') return
    let alive = true
    const tick = (): void => {
      const mine = epoch.current
      void Promise.resolve(read({ op: 'company-status' }))
        .then((view: BrainStructureView) => {
          if (alive && mine === epoch.current) setLine(view?.line || 'Off')
        })
        .catch(() => {
          if (alive && mine === epoch.current) setLine('Company knowledge is unavailable.')
        })
      if (typeof list !== 'function') return
      const generation = ++listGen.current
      void Promise.resolve(list())
        .then((value) => {
          if (alive && generation === listGen.current) setServers(listedServers(value))
        })
        .catch(() => undefined)
    }
    tick()
    const id = window.setInterval(tick, 4000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [])

  const bind = (id: string): void => {
    if (binding.current) return
    const act = window.toto.brainStructure
    if (typeof act !== 'function') return
    binding.current = true
    epoch.current += 1
    const mine = epoch.current
    void Promise.resolve(act({ op: 'bind-server', id }))
      .then((view: BrainStructureView) => {
        if (mine !== epoch.current) return
        setLine(typeof view?.line === 'string' ? view.line : '')
        if (view?.ok) setServers((current) => current.filter((item) => item.id !== id))
      })
      .catch(() => {
        if (mine === epoch.current) setLine('Company knowledge is unavailable.')
      })
      .finally(() => {
        binding.current = false
      })
  }

  const open = servers.filter((server) => server.state === 'enabled' && !server.catalogId && canAsk(server))
  return (
    <div data-connection-row="company-brain" className="flex items-start gap-2.5">
      <Library size={16} className="mt-0.5 shrink-0 text-[color:var(--cl-primary)]" aria-hidden />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Company knowledge</span>
        <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]" role="status" aria-live="polite">
          {companyKnowledgeStatus(line)}
        </p>
        {open.map((server) => (
          <button key={server.id} type="button" className={bindButton} onClick={() => bind(server.id)}>
            {bindLabel(server.label)}
          </button>
        ))}
      </div>
    </div>
  )
}
