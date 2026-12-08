import type { DashboardPayload } from './dashboard'
import { esc, shell, type RenderCtx } from './render'
import { renderAudit } from './render/pages/audit'
import { renderConnectors } from './render/pages/connectors'
import { renderEvents } from './render/pages/events'
import { renderGroups } from './render/pages/groups'
import { renderKeys } from './render/pages/keys'
import { renderLicenses } from './render/pages/licenses'
import { renderBrain } from './render/pages/brain'
import { renderModels } from './render/pages/models'
import { renderNotifications } from './render/pages/notifications'
import { renderOverview } from './render/pages/overview'
import { renderImpact } from './render/pages/impact'
import { renderRealtime } from './render/pages/realtime'
import { renderSessions } from './render/pages/sessions'
import { renderSettings } from './render/pages/settings'
import { SPA_CSS_PATH, SPA_JS_PATH } from './spa/manifest'

/**
 * Shell + composition only (plan P0.4). Every page's body-building logic lives in its own
 * module under operator/src/render/pages/<page>.ts, each exporting `render<Page>(data, ctx)`;
 * this file's only job is to call each one, assemble the `data-page` sections shell() wraps in
 * the rail, and print the outer `<html>` document. `renderConsole` stays the entry so
 * ui.console.test.ts (now split into a shell test plus one test per page module, see
 * operator/src/ui.console.test.ts and operator/src/render/pages/*.test.ts) keeps a stable
 * import, and so does operator/src/routes/admin-core.ts.
 *
 * `page: 'overview'` stays the shell() call's page because a URL hash fragment never reaches
 * the Worker (there is no way to know the real requested page at first paint); shell() itself
 * renders all three primary-action variants and operator/client/router.ts's route() flips which
 * one is visible on every hash change, including the first (plan P0.4, see
 * operator/src/render/shell.ts's `railActionFor` and its client mirror).
 */
export function renderConsole(
  data: DashboardPayload,
  opts: { nonce?: string; theme?: 'light' | 'dark' | 'system' } = {}
): string {
  const theme = opts.theme ?? 'system'
  const ctx: RenderCtx = { now: data.now, theme, nonce: opts.nonce }
  const nonceAttr = opts.nonce ? ` nonce="${esc(opts.nonce)}"` : ''
  const htmlThemeAttr = theme === 'system' ? '' : ` data-theme="${theme}"`
  const role = data.role ?? 'admin'
  const isViewer = role === 'viewer'
  const pendingApprovals = data.licenses.rows.filter((r) => r.approval !== 'approved').length

  const bodyHtml = isViewer
    ? `<section class="page wrap" data-page="impact">${renderImpact(data, ctx)}</section>`
    : `
    <section class="page wrap" data-page="overview">${renderOverview(data, ctx)}</section>
    <section class="page wrap" data-page="realtime" hidden>${renderRealtime(data, ctx)}</section>
    <section class="page wrap" data-page="map" hidden aria-hidden="true"></section>
    <section class="page wrap" data-page="sessions" hidden>${renderSessions(data, ctx)}</section>
    <section class="page wrap" data-page="impact" hidden>${renderImpact(data, ctx)}</section>
    <section class="page wrap" data-page="events" hidden>${renderEvents(data, ctx)}</section>
    <section class="page wrap" data-page="licenses" hidden>${renderLicenses(data, ctx)}</section>
    <section class="page wrap" data-page="groups" hidden>${renderGroups(data, ctx)}</section>
    <section class="page wrap" data-page="notifications" hidden>${renderNotifications(data, ctx)}</section>
    <section class="page wrap" data-page="keys" hidden>${renderKeys(data, ctx)}</section>
    <section class="page wrap" data-page="connectors" hidden>${renderConnectors(data, ctx)}</section>
    <section class="page wrap" data-page="models" hidden>${renderModels(data, ctx)}</section>
    <section class="page wrap" data-page="brain" hidden>${renderBrain(data, ctx)}</section>
    <section class="page wrap" data-page="audit" hidden>${renderAudit(data, ctx)}</section>
    <section class="page wrap" data-page="settings" hidden>${renderSettings(data, ctx)}</section>
  `

  const shellHtml = shell(ctx, {
    page: isViewer ? 'impact' : 'overview',
    title: isViewer ? 'Impact & ExCom' : 'Overview',
    live: data.kpis.live,
    email: data.email,
    role,
    navCounts: isViewer ? {} : { licenses: pendingApprovals, notifications: data.notices.length },
    bodyHtml
  })

  return `<!doctype html>
<html lang="en"${htmlThemeAttr}><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Métis Operator | Mantu Group</title>
<link rel="icon" type="image/svg+xml" href="/assets/mantu-mark.svg">
<link rel="stylesheet" href="${SPA_CSS_PATH}"${nonceAttr}>
</head>
<body data-role="${esc(role)}">
<svg id="spark-defs"><defs>
  <linearGradient id="spark-fill" x1="0" x2="0" y1="0" y2="1">
    <stop offset="0" stop-color="#e4e4e7" stop-opacity="0.28"/>
    <stop offset="1" stop-color="#e4e4e7" stop-opacity="0"/>
  </linearGradient>
</defs></svg>
${shellHtml}
<script src="${SPA_JS_PATH}" defer${nonceAttr}></script>
</body></html>`
}
