/**
 * Connectors page client controller (E12).
 *
 * Loads configured connectors from `GET /v1/admin/integrations` and the catalog from
 * `GET /v1/admin/connectors/catalog`, supports live probe/test (`POST /v1/admin/integrations/:id/test`),
 * confirmed revoke/delete, and wires both `+ Add connector` and the rail's `metis:add-connector`
 * event to open the Add Connector modal.
 */
import type { DashboardPayload } from '../../src/dashboard'
import { esc } from '../../src/render'
import { api } from '../api'
import { toast } from '../toasts'

interface CatalogField {
  key: string
  label: string
  required?: boolean
  secret?: boolean
  placeholder?: string
}

interface CatalogEntry {
  kind: string
  label: string
  category?: string
  transport?: string
  description?: string
  availability?: string
  fields: CatalogField[]
}

interface IntegrationItem {
  id: string
  kind: string
  label: string
  last4: string | null
  status: string
  health: 'connected' | 'failing' | 'untested'
  transport?: string
  mode?: string
  uses: number
  lastTestAt: number | null
  lastTest?: { ok?: boolean; detail?: string; error?: string } | null
}

let cachedCatalog: CatalogEntry[] = []
let modalListenerBound = false

function formatWhen(ts: number | null): string {
  if (!ts) return 'Never tested'
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

function healthPill(item: IntegrationItem): string {
  if (item.status === 'revoked') return '<span class="conn-health is-revoked">Revoked</span>'
  if (item.health === 'connected') return '<span class="conn-health is-connected">Connected</span>'
  if (item.health === 'failing') return '<span class="conn-health is-failing">Failing</span>'
  return '<span class="conn-health is-untested">Untested</span>'
}

function renderIntegrationsList(section: HTMLElement, rows: IntegrationItem[]): void {
  var list = section.querySelector<HTMLElement>('[data-connectors-list]')
  if (!list) return
  if (!rows.length) {
    list.innerHTML =
      '<div class="empty"><strong>No connectors yet.</strong><p class="muted">Connect a CRM, a work tool or an MCP server and Métis can reach it through the Operator.</p></div>'
    return
  }
  var body = rows
    .map(function (r) {
      var id = esc(r.id)
      var isRevoked = r.status === 'revoked'
      var actions = isRevoked
        ? '<button type="button" class="danger" data-conn-delete="' + id + '">Delete</button>'
        : '<button type="button" class="tool" data-conn-test="' +
          id +
          '">Test</button><button type="button" class="danger" data-conn-revoke="' +
          id +
          '" data-conn-label="' +
          esc(r.label) +
          '">Revoke</button>'
      return (
        '<tr data-connector-row data-connector-id="' +
        id +
        '" data-connector-label="' +
        esc(r.label) +
        '" data-connector-kind="' +
        esc(r.kind) +
        '">' +
        '<td><strong>' +
        esc(r.label) +
        '</strong><span class="imp-subcell">' +
        esc(r.kind) +
        (r.mode ? ' · ' + esc(r.mode) : '') +
        '</span></td>' +
        '<td><span class="pill">' +
        esc((r.transport || 'rest').toUpperCase()) +
        '</span></td>' +
        '<td>' +
        healthPill(r) +
        '</td>' +
        '<td class="muted">' +
        (r.last4 ? '··' + esc(r.last4) : '-') +
        '</td>' +
        '<td class="num">' +
        r.uses +
        '</td>' +
        '<td class="muted">' +
        esc(formatWhen(r.lastTestAt)) +
        '</td>' +
        '<td><div class="conn-row-actions">' +
        actions +
        '</div></td></tr>'
      )
    })
    .join('')
  list.innerHTML =
    '<div class="imp-table-wrap"><table data-connectors-table><thead><tr><th>Connector</th><th>Transport</th><th>Status</th><th>Key ending</th><th class="num">Uses</th><th>Last test</th><th></th></tr></thead><tbody>' +
    body +
    '</tbody></table></div>'

  // Bind row actions
  list.querySelectorAll<HTMLButtonElement>('[data-conn-test]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-conn-test') || ''
      btn.disabled = true
      btn.textContent = 'Testing...'
      var res = (await api('/v1/admin/integrations/' + encodeURIComponent(id) + '/test', {})) as {
        ok?: boolean
        health?: string
        result?: { ok?: boolean; error?: string; detail?: string }
        error?: string
      }
      btn.disabled = false
      btn.textContent = 'Test'
      if (res && res.ok) {
        var passed = res.result && res.result.ok
        toast({
          kind: passed ? 'ok' : 'error',
          text: passed
            ? 'Connection probe succeeded.'
            : (res.result && (res.result.error || res.result.detail)) || 'Connection probe failed.'
        })
        void loadConnectors(section)
      } else {
        toast({ kind: 'error', text: (res && res.error) || 'Could not test connector.' })
      }
    })
  })

  list.querySelectorAll<HTMLButtonElement>('[data-conn-revoke]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-conn-revoke') || ''
      var label = btn.getAttribute('data-conn-label') || 'this connector'
      if (
        typeof window.confirm === 'function' &&
        !window.confirm('Revoke connector "' + label + '"? Fleet seats will immediately lose access to it.')
      ) {
        return
      }
      var res = (await api('/v1/admin/integrations/' + encodeURIComponent(id) + '/revoke', {})) as {
        ok?: boolean
        error?: string
      }
      if (res && res.ok) {
        toast({ kind: 'ok', text: 'Connector revoked.' })
        void loadConnectors(section)
      } else {
        toast({ kind: 'error', text: (res && res.error) || 'Could not revoke connector.' })
      }
    })
  })

  list.querySelectorAll<HTMLButtonElement>('[data-conn-delete]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-conn-delete') || ''
      if (typeof window.confirm === 'function' && !window.confirm('Delete this revoked connector permanently?')) {
        return
      }
      var res = (await api('/v1/admin/integrations/' + encodeURIComponent(id), undefined, 'DELETE')) as {
        ok?: boolean
        error?: string
      }
      if (res && res.ok) {
        toast({ kind: 'ok', text: 'Connector deleted.' })
        void loadConnectors(section)
      } else {
        toast({ kind: 'error', text: (res && res.error) || 'Could not delete connector.' })
      }
    })
  })
}

function renderCatalog(section: HTMLElement, catalog: CatalogEntry[]): void {
  var grid = section.querySelector<HTMLElement>('[data-connectors-catalog]')
  if (!grid) return
  if (!catalog.length) {
    grid.innerHTML = '<div class="empty">Connector catalog is unavailable.</div>'
    return
  }
  grid.innerHTML = catalog
    .map(function (c) {
      var ready = !c.availability || c.availability === 'ready'
      var badge = ready ? '<span class="pill up">Ready</span>' : '<span class="pill">OAuth setup</span>'
      var btn = ready
        ? '<button type="button" class="tool" data-catalog-pick="' + esc(c.kind) + '">Configure</button>'
        : '<span class="muted">Needs OAuth env</span>'
      return (
        '<div class="conn-cat-item">' +
        '<div class="conn-cat-top"><strong>' +
        esc(c.label) +
        '</strong>' +
        badge +
        '</div>' +
        '<p class="conn-cat-desc">' +
        esc(c.description || (c.transport || 'REST').toUpperCase() + ' connector') +
        '</p>' +
        '<div class="conn-cat-foot"><span class="muted">' +
        esc((c.transport || 'rest').toUpperCase()) +
        '</span>' +
        btn +
        '</div></div>'
      )
    })
    .join('')

  grid.querySelectorAll<HTMLButtonElement>('[data-catalog-pick]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      openConnectorModal(section, btn.getAttribute('data-catalog-pick') || undefined)
    })
  })
}

function renderKindFields(section: HTMLElement, kind: string): void {
  var box = section.querySelector<HTMLElement>('[data-connector-fields]')
  if (!box) return
  var entry = cachedCatalog.find(function (c) {
    return c.kind === kind
  })
  if (!entry || !entry.fields) {
    box.innerHTML = ''
    return
  }
  box.innerHTML = entry.fields
    .map(function (f) {
      var isSecret = f.key === 'credential' || f.secret === true
      var inputType = isSecret ? 'password' : f.key === 'baseUrl' ? 'url' : 'text'
      var req = f.required ? ' required' : ''
      var name = f.key === 'credential' ? 'credential' : 'config.' + f.key
      return (
        '<label>' +
        esc(f.label) +
        (f.required ? ' *' : '') +
        '<input name="' +
        esc(name) +
        '" type="' +
        inputType +
        '"' +
        req +
        ' placeholder="' +
        esc(f.placeholder || '') +
        '"></label>'
      )
    })
    .join('')
}

function openConnectorModal(section: HTMLElement, preselectKind?: string): void {
  var modal = section.querySelector<HTMLElement>('[data-connector-modal]')
  var select = section.querySelector<HTMLSelectElement>('[data-connector-kind-select]')
  var probeMsg = section.querySelector<HTMLElement>('[data-connector-probe-msg]')
  if (!modal || !select) return
  var ready = cachedCatalog.filter(function (c) {
    return !c.availability || c.availability === 'ready'
  })
  var list = ready.length ? ready : cachedCatalog
  select.innerHTML = list
    .map(function (c) {
      return '<option value="' + esc(c.kind) + '">' + esc(c.label) + '</option>'
    })
    .join('')
  if (
    preselectKind &&
    list.some(function (c) {
      return c.kind === preselectKind
    })
  ) {
    select.value = preselectKind
  }
  if (select.value) renderKindFields(section, select.value)
  if (probeMsg) probeMsg.textContent = ''
  modal.hidden = false
}

function collectFormPayload(form: HTMLFormElement): {
  kind: string
  label: string
  credential: string
  config: Record<string, string>
  mode: string
  allowWrites: boolean
  notes: string
} {
  var fd = new FormData(form)
  var config: Record<string, string> = {}
  fd.forEach(function (val, key) {
    if (key.indexOf('config.') === 0) {
      config[key.slice(7)] = String(val || '').trim()
    }
  })
  return {
    kind: String(fd.get('kind') || '').trim(),
    label: String(fd.get('label') || '').trim(),
    credential: String(fd.get('credential') || '').trim(),
    config: config,
    mode: String(fd.get('mode') || 'brokered'),
    allowWrites: fd.get('allowWrites') === 'on',
    notes: String(fd.get('notes') || '').trim()
  }
}

async function loadConnectors(section: HTMLElement): Promise<void> {
  var [listRes, catRes] = await Promise.all([api('/v1/admin/integrations'), api('/v1/admin/connectors/catalog')])
  var listBody = listRes as { ok?: boolean; integrations?: IntegrationItem[] } | null
  var catBody = catRes as { ok?: boolean; catalog?: CatalogEntry[] } | null
  if (catBody && catBody.ok && Array.isArray(catBody.catalog)) {
    cachedCatalog = catBody.catalog
    renderCatalog(section, cachedCatalog)
  }
  if (listBody && listBody.ok && Array.isArray(listBody.integrations)) {
    renderIntegrationsList(section, listBody.integrations)
  }
}

export function initConnectors(section: HTMLElement, data: DashboardPayload | null): void {
  void data
  var root = section.querySelector<HTMLElement>('[data-connectors-root]')
  if (!root) return

  if (!root.dataset.connHydrated) {
    root.dataset.connHydrated = '1'
    void loadConnectors(section)
  }

  var refreshBtn = section.querySelector<HTMLButtonElement>('[data-connectors-refresh]')
  if (refreshBtn && !refreshBtn.dataset.connBound) {
    refreshBtn.dataset.connBound = '1'
    refreshBtn.addEventListener('click', function () {
      void loadConnectors(section)
    })
  }

  section.querySelectorAll<HTMLButtonElement>('[data-connector-add-open]').forEach(function (btn) {
    if (btn.dataset.connBound) return
    btn.dataset.connBound = '1'
    btn.addEventListener('click', function () {
      openConnectorModal(section)
    })
  })

  var modal = section.querySelector<HTMLElement>('[data-connector-modal]')
  var closeBtn = section.querySelector<HTMLButtonElement>('[data-connector-modal-close]')
  if (closeBtn && !closeBtn.dataset.connBound) {
    closeBtn.dataset.connBound = '1'
    closeBtn.addEventListener('click', function () {
      if (modal) modal.hidden = true
    })
  }

  var kindSel = section.querySelector<HTMLSelectElement>('[data-connector-kind-select]')
  if (kindSel && !kindSel.dataset.connBound) {
    kindSel.dataset.connBound = '1'
    kindSel.addEventListener('change', function () {
      renderKindFields(section, kindSel!.value)
    })
  }

  var form = section.querySelector<HTMLFormElement>('[data-connector-form]')
  var probeMsg = section.querySelector<HTMLElement>('[data-connector-probe-msg]')
  var testDraftBtn = section.querySelector<HTMLButtonElement>('[data-connector-test-draft]')
  if (testDraftBtn && form && !testDraftBtn.dataset.connBound) {
    testDraftBtn.dataset.connBound = '1'
    testDraftBtn.addEventListener('click', async function () {
      var payload = collectFormPayload(form!)
      if (probeMsg) probeMsg.textContent = 'Testing connection...'
      var res = (await api('/v1/admin/integrations/test', {
        kind: payload.kind,
        credential: payload.credential,
        config: payload.config
      })) as { ok?: boolean; result?: { ok?: boolean; error?: string; detail?: string }; error?: string }
      if (res && res.ok && res.result) {
        if (probeMsg) {
          probeMsg.textContent = res.result.ok
            ? 'Connection succeeded.'
            : res.result.error || res.result.detail || 'Connection failed.'
        }
      } else if (probeMsg) {
        probeMsg.textContent = (res && res.error) || 'Could not run connection test.'
      }
    })
  }

  if (form && !form.dataset.connBound) {
    form.dataset.connBound = '1'
    form.addEventListener('submit', async function (e) {
      e.preventDefault()
      var payload = collectFormPayload(form!)
      var res = (await api('/v1/admin/integrations', payload)) as { ok?: boolean; error?: string }
      if (res && res.ok) {
        toast({ kind: 'ok', text: 'Connector added.' })
        form!.reset()
        if (modal) modal.hidden = true
        void loadConnectors(section)
      } else {
        var err = (res && res.error) || 'Could not add connector.'
        if (probeMsg) probeMsg.textContent = err
        toast({ kind: 'error', text: err })
      }
    })
  }

  if (!modalListenerBound) {
    modalListenerBound = true
    window.addEventListener('metis:add-connector', function () {
      var sec = document.querySelector<HTMLElement>('[data-page="connectors"]')
      if (sec) openConnectorModal(sec)
    })
  }
}
