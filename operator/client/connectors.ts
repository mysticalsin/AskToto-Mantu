/**
 * Connectors page test drawer. Opens from a ready catalog tile or `metis:add-connector`,
 * runs POST /v1/admin/integrations/test, and never saves a connection.
 */
import { api } from './api'
import { esc } from '../src/render'

type CatalogField = { key?: string; label?: string; secret?: boolean; placeholder?: string }
type CatalogEntry = {
  kind: string
  label: string
  docsUrl?: string
  auth?: string
  availability?: string
  fields?: CatalogField[]
}

var started = false

function readCatalog(): CatalogEntry[] {
  var el = document.getElementById('connector-catalog')
  if (!el || !el.textContent) return []
  try {
    var parsed = JSON.parse(el.textContent)
    return Array.isArray(parsed) ? parsed : []
  } catch (e) {
    return []
  }
}

function renderFields(fields: CatalogField[]): string {
  var hasCredential = false
  for (var i = 0; i < fields.length; i++) {
    if (fields[i].key === 'credential') hasCredential = true
  }
  var secretUsed = false
  var html = ''
  for (var j = 0; j < fields.length; j++) {
    var field = fields[j]
    var key = String(field.key || '')
    var isCredential = key === 'credential' || (!hasCredential && !!field.secret && !secretUsed)
    if (isCredential && key !== 'credential') secretUsed = true
    var id = 'connector-field-' + key
    var placeholder = field.placeholder ? ' placeholder="' + esc(field.placeholder) + '"' : ''
    html +=
      '<div class="seat-field"><label class="lbl" for="' +
      esc(id) +
      '">' +
      esc(field.label || key) +
      '</label><input id="' +
      esc(id) +
      '" data-config-field="' +
      esc(key) +
      '"' +
      (isCredential ? ' data-credential="1"' : '') +
      ' type="' +
      (isCredential || field.secret ? 'password' : 'text') +
      '"' +
      placeholder +
      '></div>'
  }
  return html + '<p id="connection-drawer-result"></p>'
}

function setDocs(drawer: HTMLElement, url: string | undefined): void {
  var docs = drawer.querySelector<HTMLAnchorElement>('a.chip')
  if (!url) {
    if (docs) docs.remove()
    return
  }
  if (!docs) {
    docs = document.createElement('a')
    docs.className = 'chip'
    docs.target = '_blank'
    docs.rel = 'noreferrer'
    docs.textContent = 'Docs'
    var close = drawer.querySelector('#connection-drawer-close')
    if (close && close.parentNode) close.parentNode.insertBefore(docs, close)
  }
  docs.setAttribute('href', url)
}

function show(entry: CatalogEntry): void {
  var drawer = document.getElementById('connection-drawer')
  if (!drawer) return
  drawer.setAttribute('data-connector', entry.kind)
  var title = drawer.querySelector('[data-drawer-title]')
  if (title) title.textContent = entry.label
  var img = drawer.querySelector('img')
  if (img) {
    img.setAttribute('src', '/assets/logos/' + entry.kind + '.svg')
    img.setAttribute('alt', entry.label)
  }
  setDocs(drawer, entry.docsUrl)
  var body = drawer.querySelector('[data-drawer-body]')
  if (body) body.innerHTML = renderFields(entry.fields || [])
  drawer.hidden = false
}

function resultText(res: { error?: unknown; health?: unknown } | null): string {
  if (!res) return ''
  if (typeof res.error === 'string' && res.error) return res.error
  if (typeof res.health === 'string') return res.health
  if (res.health != null) return JSON.stringify(res.health)
  return ''
}

async function runTest(): Promise<void> {
  var drawer = document.getElementById('connection-drawer')
  if (!drawer) return
  var kind = drawer.getAttribute('data-connector') || ''
  var credential = ''
  var config: Record<string, string> = {}
  var inputs = drawer.querySelectorAll<HTMLInputElement>('[data-config-field]')
  inputs.forEach(function (input) {
    var key = input.getAttribute('data-config-field') || ''
    if (!key) return
    if (input.hasAttribute('data-credential') && !credential) credential = input.value
    else config[key] = input.value
  })
  var result = drawer.querySelector<HTMLElement>('#connection-drawer-result')
  if (!result) {
    var host = drawer.querySelector('[data-drawer-body]')
    if (host) {
      result = document.createElement('p')
      result.id = 'connection-drawer-result'
      host.appendChild(result)
    }
  }
  var res = await api('/v1/admin/integrations/test', { kind: kind, credential: credential, config: config })
  if (result) result.textContent = resultText(res)
}

function onClick(event: Event): void {
  var target = event.target
  if (!(target instanceof Element)) return
  var tile = target.closest('[data-catalog-tile]')
  if (tile) {
    if (tile.hasAttribute('data-inert')) return
    var kind = tile.getAttribute('data-catalog-tile')
    var entries = readCatalog()
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].kind === kind) {
        show(entries[i])
        break
      }
    }
    return
  }
  if (target.closest('#connection-drawer-close')) {
    var drawer = document.getElementById('connection-drawer')
    if (drawer) drawer.hidden = true
    return
  }
  if (target.closest('#connection-drawer-test')) void runTest()
}

function onAdd(): void {
  var entries = readCatalog()
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].availability !== 'needs-oauth') {
      show(entries[i])
      return
    }
  }
}

export function initConnectors(): void {
  if (started) return
  started = true
  document.addEventListener('click', onClick)
  window.addEventListener('metis:add-connector', onAdd)
}
