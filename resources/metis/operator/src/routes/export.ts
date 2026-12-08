/**
 * `GET /v1/admin/export.csv` and `GET /v1/admin/export.xlsx` (task B10, plan D11, E7, E9):
 * admin/owner export for all tables, plus zero-PII `excom_pack` (6-sheet Board Pack XLSX) and
 * `impact_groups` for read-only ExCom viewers (`VIEWER_EMAILS`). Every export writes one `export`
 * audit row with the table, format, row count and filter set once streaming completes.
 */
import { noStoreHeaders, json } from '../http'
import { buildMultiSheetXlsxStream, buildXlsxStream } from '../export/xlsx'
import { csvRows } from '../export/csv'
import {
  buildExcomPackSheets,
  EXPORT_TABLES,
  exportTableDef,
  filtersFromSearchParams,
  isExportTable,
  type ExportFilters,
  type ExportRow,
  type ExportTable
} from '../export/tables'
import { auditLog, type AdminCtx } from './admin-ctx'
import { defineRoute } from './registry'
import { readOperatorSettings } from './settings-store'

const VIEWER_ALLOWED_TABLES = new Set<ExportTable>(['excom_pack', 'impact_groups'])
const IMPACT_TABLES = new Set<ExportTable>(['excom_pack', 'impact_groups', 'impact_users'])

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** `yyyymmdd-hhmm`, UTC, so the filename is stable regardless of the server's local timezone. */
function timestampForFilename(now: number): string {
  const d = new Date(now)
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`
}

function filenameFor(table: ExportTable, ext: 'csv' | 'xlsx', now: number): string {
  return `metis-operator-${table}-${timestampForFilename(now)}.${ext}`
}

function parseTable(ctx: AdminCtx): ExportTable | null {
  const raw = ctx.url.searchParams.get('table')
  return isExportTable(raw) ? raw : null
}

function badTableResponse() {
  return json({ ok: false, error: `table must be one of ${EXPORT_TABLES.join(', ')}` }, 400)
}

function viewerForbiddenResponse() {
  return json({ ok: false, error: 'ADMIN_REQUIRED', code: 'VIEWER_FORBIDDEN' }, 403)
}

/** Re-yields every batch unchanged, but tallies the total row count as it goes, so the caller can
 *  audit the real number of rows the Worker produced without buffering them a second time. */
async function* countingBatches(
  source: AsyncGenerator<ExportRow[]>,
  onCount: (n: number) => void
): AsyncGenerator<ExportRow[]> {
  let count = 0
  for await (const batch of source) {
    count += batch.length
    yield batch
  }
  onCount(count)
}

/** Adapts an async generator of string/byte chunks into a `ReadableStream`, running `onFinish` once
 *  the generator is exhausted (and therefore the true row count is known) but before the stream
 *  closes - the Workers runtime keeps the request alive for exactly that long. */
function streamFrom(
  chunks: AsyncGenerator<Uint8Array | string>,
  onFinish: () => Promise<void>
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let result: IteratorResult<Uint8Array | string>
      try {
        result = await chunks.next()
      } catch (err) {
        controller.error(err)
        return
      }
      if (result.done) {
        try {
          await onFinish()
        } finally {
          controller.close()
        }
        return
      }
      controller.enqueue(typeof result.value === 'string' ? encoder.encode(result.value) : result.value)
    }
  })
}

function auditDetail(table: ExportTable, format: 'csv' | 'xlsx', rowCount: number, filters: ExportFilters): string {
  const { valueSettings: _vs, ...loggedFilters } = filters
  return `table ${table} format ${format} rows ${rowCount} filters ${JSON.stringify(loggedFilters)}`.slice(0, 500)
}

/** Read-cost rate limit (security review, medium): an export can read up to `MAX_ROWS` (50,000) rows
 *  and hold a streamed response open, so it costs far more than a typical admin GET - shared by both
 *  formats under one bucket key per signed-in admin, same 60 s window `hitRate` uses everywhere else. */
const EXPORT_RATE_WINDOW_MS = 60_000
const EXPORT_RATE_MAX = 10

async function exportRateLimited(ctx: AdminCtx): Promise<Response | null> {
  const limited = await ctx.store.hitRate(
    `admin-read-export:${ctx.email}`,
    ctx.now,
    EXPORT_RATE_WINDOW_MS,
    EXPORT_RATE_MAX
  )
  if (!limited) return null
  return json({ ok: false, error: 'rate limited', code: 'rate', retryAfterMs: EXPORT_RATE_WINDOW_MS }, 429)
}

async function attachImpactSettings(ctx: AdminCtx, table: ExportTable, filters: ExportFilters): Promise<ExportFilters> {
  if (!IMPACT_TABLES.has(table)) return filters
  const { values } = await readOperatorSettings(ctx.env.DB)
  return {
    ...filters,
    valueSettings: {
      hourlyRate: values.hourlyRate,
      currency: values.currency,
      usdToCurrencyRate: values.usdToCurrencyRate,
      replacedToolName: values.replacedToolName,
      replacedToolMonthlyPerSeat: values.replacedToolMonthlyPerSeat,
      targetAdoptionPct: values.targetAdoptionPct,
      targetHabitualPct: values.targetHabitualPct,
      dormantThresholdDays: values.dormantThresholdDays
    }
  }
}

export function registerExportRoutes(): void {
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/export.csv',
    auth: 'admin',
    viewerAllowed: true,
    handler: async (_request, ctx) => {
      const table = parseTable(ctx)
      if (ctx.role === 'viewer' && (!table || !VIEWER_ALLOWED_TABLES.has(table))) {
        return viewerForbiddenResponse()
      }
      const limited = await exportRateLimited(ctx)
      if (limited) return limited
      if (!table) return badTableResponse()
      const baseFilters: ExportFilters = { ...filtersFromSearchParams(ctx.url.searchParams), now: ctx.now }
      const filters = await attachImpactSettings(ctx, table, baseFilters)
      const def = exportTableDef(table)
      let rowCount = 0
      const counted = countingBatches(def.rows(ctx.store, filters), (n) => {
        rowCount = n
      })
      const body = streamFrom(csvRows(def.columns, counted), async () => {
        await auditLog(ctx, 'export', null, auditDetail(table, 'csv', rowCount, baseFilters))
      })
      return new Response(body, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${filenameFor(table, 'csv', ctx.now)}"`,
          ...noStoreHeaders()
        }
      })
    }
  })

  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/export.xlsx',
    auth: 'admin',
    viewerAllowed: true,
    handler: async (_request, ctx) => {
      const table = parseTable(ctx)
      if (ctx.role === 'viewer' && (!table || !VIEWER_ALLOWED_TABLES.has(table))) {
        return viewerForbiddenResponse()
      }
      const limited = await exportRateLimited(ctx)
      if (limited) return limited
      if (!table) return badTableResponse()
      const baseFilters: ExportFilters = { ...filtersFromSearchParams(ctx.url.searchParams), now: ctx.now }
      const filters = await attachImpactSettings(ctx, table, baseFilters)

      if (table === 'excom_pack') {
        const { sheets, totalRows } = await buildExcomPackSheets(ctx.store, filters)
        const body = streamFrom(
          buildMultiSheetXlsxStream(sheets, { now: new Date(ctx.now) }),
          async () => {
            await auditLog(ctx, 'export', null, auditDetail(table, 'xlsx', totalRows, baseFilters))
          }
        )
        return new Response(body, {
          headers: {
            'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'content-disposition': `attachment; filename="${filenameFor(table, 'xlsx', ctx.now)}"`,
            ...noStoreHeaders()
          }
        })
      }

      const def = exportTableDef(table)
      let rowCount = 0
      const counted = countingBatches(def.rows(ctx.store, filters), (n) => {
        rowCount = n
      })
      const body = streamFrom(
        buildXlsxStream({ columns: def.columns, sheetName: table, batches: counted, now: new Date(ctx.now) }),
        async () => {
          await auditLog(ctx, 'export', null, auditDetail(table, 'xlsx', rowCount, baseFilters))
        }
      )
      return new Response(body, {
        headers: {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="${filenameFor(table, 'xlsx', ctx.now)}"`,
          ...noStoreHeaders()
        }
      })
    }
  })
}
