/**
 * Groups page client interactions: governance seeding, custom group creation, tier updates,
 * member add/remove, group-scoped license issuance, and assigning valid seats to governance groups.
 */
import type { DashboardPayload } from '../../src/dashboard'
import { api } from '../api'
import { rerender } from '../main'
import { toast } from '../toasts'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function initGroups(section: HTMLElement, _data: DashboardPayload | null): void {
  // 1. Initialize 6 Mantu governance groups
  section.querySelectorAll<HTMLButtonElement>('[data-groups-seed-governance]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      btn.disabled = true
      var j = await api('/v1/admin/groups/seed-governance', {})
      btn.disabled = false
      if (j && j.ok) {
        var count = Array.isArray(j.created) ? j.created.length : 0
        toast({
          kind: 'ok',
          text: count > 0 ? 'Initialized ' + count + ' governance group(s).' : 'All governance groups already exist.'
        })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not initialize governance groups.' })
      }
    })
  })

  // 2. Toggle create-group panel
  var panel = section.querySelector<HTMLElement>('[data-group-create-panel]')
  section.querySelectorAll<HTMLButtonElement>('[data-group-create-open]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', function () {
      if (panel) panel.hidden = !panel.hidden
    })
  })
  section.querySelectorAll<HTMLButtonElement>('[data-group-create-cancel]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', function () {
      if (panel) panel.hidden = true
    })
  })

  // 3. Create custom group
  var createForm = section.querySelector<HTMLFormElement>('[data-group-create-form]')
  if (createForm && !createForm.dataset.govBound) {
    createForm.dataset.govBound = '1'
    createForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(createForm!)
      var j = await api('/v1/admin/groups', {
        name: String(fd.get('name') || '').trim(),
        tier: String(fd.get('tier') || 'metis').trim(),
        notes: String(fd.get('notes') || '').trim()
      })
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Group created.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not create group.' })
      }
    })
  }

  // 4. Change group tier
  section.querySelectorAll<HTMLSelectElement>('[data-group-tier]').forEach(function (sel) {
    if (sel.dataset.govBound) return
    sel.dataset.govBound = '1'
    sel.addEventListener('change', async function () {
      var id = sel.getAttribute('data-group-tier') || ''
      var j = await api('/v1/admin/groups/' + encodeURIComponent(id), { tier: sel.value }, 'PATCH')
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Group tier updated.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not update tier.' })
      }
    })
  })

  // 5. Add member (email or valid device ID)
  section.querySelectorAll<HTMLFormElement>('[data-group-member-add]').forEach(function (form) {
    if (form.dataset.govBound) return
    form.dataset.govBound = '1'
    form.addEventListener('submit', async function (e) {
      e.preventDefault()
      var id = form.getAttribute('data-group-member-add') || ''
      var fd = new FormData(form)
      var member = String(fd.get('member') || '').trim()
      if (!member) return
      var kind = EMAIL_RE.test(member) ? 'email' : 'device'
      var j = await api('/v1/admin/groups/' + encodeURIComponent(id) + '/members', { member: member, kind: kind })
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Added ' + member + '.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not add member.' })
      }
    })
  })

  // 6. Remove member
  section.querySelectorAll<HTMLButtonElement>('[data-group-member-remove]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-group-member-remove') || ''
      var member = btn.getAttribute('data-member') || ''
      var j = await api(
        '/v1/admin/groups/' + encodeURIComponent(id) + '/members/' + encodeURIComponent(member),
        undefined,
        'DELETE'
      )
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Removed ' + member + '.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not remove member.' })
      }
    })
  })

  // 7. Generate group-scoped license
  section.querySelectorAll<HTMLButtonElement>('[data-group-license-gen]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-group-license-gen') || ''
      btn.disabled = true
      var j = await api('/v1/admin/groups/' + encodeURIComponent(id) + '/licenses/generate', { days: 90 })
      btn.disabled = false
      if (j && j.ok && j.license) {
        var box = section.querySelector<HTMLElement>('[data-group-once="' + id + '"]')
        var input = section.querySelector<HTMLInputElement>('[data-group-once-val="' + id + '"]')
        if (box && input) {
          input.value = j.license
          box.hidden = false
        }
        toast({ kind: 'ok', text: 'Group license issued (90d). Copy it now.' })
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not issue group license.' })
      }
    })
  })

  section.querySelectorAll<HTMLButtonElement>('[data-group-once-copy]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-group-once-copy') || ''
      var input = section.querySelector<HTMLInputElement>('[data-group-once-val="' + id + '"]')
      if (input && input.value && navigator.clipboard) {
        await navigator.clipboard.writeText(input.value)
        toast({ kind: 'ok', text: 'License copied.' })
      }
    })
  })

  // 8. Delete custom group (with safety confirmation)
  section.querySelectorAll<HTMLButtonElement>('[data-group-delete]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      var id = btn.getAttribute('data-group-delete') || ''
      if (
        typeof window.confirm === 'function' &&
        !window.confirm('Delete this custom group? Members will become unassigned.')
      ) {
        return
      }
      var j = await api('/v1/admin/groups/' + encodeURIComponent(id), undefined, 'DELETE')
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Group deleted.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not delete group.' })
      }
    })
  })

  // 9. Assign an unassigned valid seat directly into a governance group
  section.querySelectorAll<HTMLButtonElement>('[data-assign-seat]').forEach(function (btn) {
    if (btn.dataset.govBound) return
    btn.dataset.govBound = '1'
    btn.addEventListener('click', async function () {
      var deviceId = btn.getAttribute('data-assign-seat') || ''
      var email = (btn.getAttribute('data-assign-email') || '').trim()
      var sel = section.querySelector<HTMLSelectElement>('[data-assign-group-for="' + deviceId + '"]')
      var groupId = sel ? sel.value : ''
      if (!groupId) return
      var payload = EMAIL_RE.test(email) ? { member: email, kind: 'email' } : { member: deviceId, kind: 'device' }
      btn.disabled = true
      var j = await api('/v1/admin/groups/' + encodeURIComponent(groupId) + '/members', payload)
      btn.disabled = false
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Seat assigned to governance group.' })
        rerender('groups')
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not assign seat.' })
      }
    })
  })
}
