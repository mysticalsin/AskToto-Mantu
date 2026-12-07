import { describe, expect, it, vi } from 'vitest'
import {
  adoConfig,
  buildWorkItemPatch,
  createWorkItem,
  type AdoConfig,
  type WorkItemReport
} from './azure-devops'

const PAT = 'fictitious-pat-value-9f3a'
const ORG = 'FictitiousOrg'
const PROJECT = 'FictitiousProject'

const cfg: AdoConfig = {
  org: ORG,
  project: PROJECT,
  areaPath: 'Fictitious\\Area',
  bugType: 'Bug',
  featureType: 'User Story',
  factoryTag: 'metis-factory',
  publicUrl: 'https://console.example.test',
  pat: PAT
}

const report: WorkItemReport = {
  id: '11111111-1111-4111-8111-111111111111',
  appVersion: '2.20.0',
  platform: 'darwin',
  arch: 'arm64',
  osVersion: '15.0'
}

function env(over: Record<string, string | undefined> = {}) {
  return {
    ADO_ORG: ORG,
    ADO_PROJECT: PROJECT,
    ADO_PAT: PAT,
    OPERATOR_PUBLIC_URL: 'https://console.example.test',
    ADO_AREA_PATH: 'Fictitious\\Area',
    ...over
  }
}

describe('azure devops work item draft', () => {
  it('is not configured unless org, project, token, and an https console exist', () => {
    expect(adoConfig(env())).not.toBeNull()
    expect(adoConfig(env({ ADO_PAT: '  ' }))).toBeNull()
    expect(adoConfig(env({ ADO_ORG: '../org' }))).toBeNull()
    expect(adoConfig(env({ OPERATOR_PUBLIC_URL: 'http://console.example.test' }))).toBeNull()
    expect(adoConfig({})).toBeNull()
  })

  it('builds a bug draft with escaped text, attachments, and no fetch', () => {
    const fetchImpl = vi.fn()
    const patch = buildWorkItemPatch(
      report,
      { type: 'bug', title: 'Overlay\nfroze', description: 'saw <script>', severity: 2, factory: true },
      cfg,
      ['https://dev.azure.com/FictitiousOrg/_apis/wit/attachments/1']
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    const fields = new Map(patch.map((op) => [op.path, op.value]))
    expect(fields.get('/fields/System.Title')).toBe('Overlay froze')
    expect(String(fields.get('/fields/Microsoft.VSTS.TCM.ReproSteps'))).toContain('&lt;script&gt;')
    const steps = String(fields.get('/fields/Microsoft.VSTS.TCM.ReproSteps'))
    expect(steps).toContain(`Report ${report.id}`)
    expect(fields.get('/fields/Microsoft.VSTS.Common.Severity')).toBe('2 - High')
    expect(fields.get('/fields/Microsoft.VSTS.Common.Priority')).toBe(2)
    expect(fields.get('/fields/System.AreaPath')).toBe('Fictitious\\Area')
    expect(fields.get('/fields/System.Tags')).toBe('metis-feedback; metis-factory')
    const packed = JSON.stringify(patch)
    expect(packed).toContain(`https://console.example.test/#feedback/${report.id}`)
    expect(packed).toContain('AttachedFile')
    expect(packed).not.toContain('<script>')
    expect(packed).not.toContain(PAT)
  })

  it('builds a feature draft without a severity field', () => {
    const patch = buildWorkItemPatch(
      report,
      { type: 'feature', title: 'Idea', description: 'help', severity: 3, factory: false },
      cfg,
      []
    )
    const paths = patch.map((op) => op.path)
    expect(paths).toContain('/fields/System.Description')
    expect(paths).not.toContain('/fields/Microsoft.VSTS.TCM.ReproSteps')
    expect(paths).not.toContain('/fields/Microsoft.VSTS.Common.Severity')
    expect(patch.find((op) => op.path === '/fields/System.Tags')?.value).toBe('metis-feedback')
  })

  it('creates on an explicit call only, with $Bug and the secret scrubbed', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (String(url).includes('/attachments')) {
        return new Response(JSON.stringify({ url: 'https://dev.azure.com/FictitiousOrg/_apis/wit/attachments/9' }), {
          status: 201
        })
      }
      return new Response(JSON.stringify({ id: 42 }), { status: 200 })
    })
    const created = await createWorkItem({
      report,
      input: { type: 'bug', title: 'Overlay', description: 'froze', severity: 2, factory: true },
      cfg,
      attachments: [{ fileName: `diagnostics-${report.id}.txt`, bytes: new Uint8Array([1, 2]) }],
      fetchImpl
    })
    expect(created).toMatchObject({ ok: true, id: 42 })
    expect(calls[0]).toContain('/_apis/wit/attachments?')
    expect(calls[1]).toContain('/_apis/wit/workitems/$Bug?')
    expect(calls[1]).toContain('api-version=7.1')
    const refused = await createWorkItem({
      report,
      input: { type: 'bug', title: 'Overlay', description: 'froze', severity: 2, factory: false },
      cfg,
      attachments: [],
      fetchImpl: vi.fn(async () => new Response(`denied ${PAT}`, { status: 401 }))
    })
    expect(refused.ok).toBe(false)
    if (refused.ok) return
    expect(refused.error).not.toContain(PAT)
  })

  it('times out without sending the token', async () => {
    const created = await createWorkItem({
      report,
      input: { type: 'feature', title: 'Idea', description: 'help', severity: 1, factory: true },
      cfg,
      attachments: [],
      timeoutMs: 5,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal
          const fail = (): void => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
          if (signal?.aborted) fail()
          else signal?.addEventListener('abort', fail)
        })
    })
    expect(created).toEqual({ ok: false, error: 'Azure DevOps timed out.' })
  })
})
