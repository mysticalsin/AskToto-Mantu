import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isPlaceholderDatabaseId,
  parseStatements,
  resolveDatabaseName,
  stripJsonComments
} from '../scripts/migrate.mjs'
import { USAGE_MIGRATIONS } from './usage-reconcile'

const OPERATOR_ROOT = join(__dirname, '..')
const schemaSql = readFileSync(join(OPERATOR_ROOT, 'schema.sql'), 'utf8')
const schemaAlterSql = readFileSync(join(OPERATOR_ROOT, 'schema-alter.sql'), 'utf8')
const wranglerJsonc = readFileSync(join(OPERATOR_ROOT, 'wrangler.jsonc'), 'utf8')

describe('migrate.mjs statement parsing and idempotency contract', () => {
  it('parseStatements splits both files into non-empty, comment-free statements', () => {
    for (const sql of [schemaSql, schemaAlterSql]) {
      const statements = parseStatements(sql)
      expect(statements.length).toBeGreaterThan(10)
      for (const stmt of statements) {
        expect(stmt.trim().length).toBeGreaterThan(0)
        expect(stmt).not.toMatch(/^--/m)
      }
    }
  })

  it('every CREATE TABLE in schema.sql and schema-alter.sql is IF NOT EXISTS', () => {
    for (const sql of [schemaSql, schemaAlterSql]) {
      for (const stmt of parseStatements(sql)) {
        if (/^CREATE TABLE\b/i.test(stmt)) {
          expect(stmt).toMatch(/^CREATE TABLE IF NOT EXISTS\b/i)
        }
      }
    }
  })

  it('every CREATE INDEX in schema.sql and schema-alter.sql is IF NOT EXISTS', () => {
    for (const sql of [schemaSql, schemaAlterSql]) {
      for (const stmt of parseStatements(sql)) {
        if (/^CREATE (UNIQUE )?INDEX\b/i.test(stmt)) {
          expect(stmt).toMatch(/^CREATE (UNIQUE )?INDEX IF NOT EXISTS\b/i)
        }
      }
    }
  })

  it('schema-alter.sql ALTERs only known additive tables, including versioned speech columns', () => {
    const allowed = new Set([
      'seats',
      'crm_sends',
      'issued_licenses',
      'audit',
      'pulses',
      'asks',
      'integrations',
      'speech_sessions',
      'speech_grants'
    ])
    for (const stmt of parseStatements(schemaAlterSql)) {
      const m = /^ALTER TABLE (\w+)/i.exec(stmt)
      if (m) expect(allowed.has(m[1])).toBe(true)
    }
  })

  it('schema-alter.sql carries every crm_sends column in its CREATE TABLE (not just the original subset)', () => {
    const stmt = parseStatements(schemaAlterSql).find((s) => /^CREATE TABLE IF NOT EXISTS crm_sends/i.test(s))
    expect(stmt).toBeTruthy()
    for (const col of ['meeting_hash', 'attempt', 'latency_ms', 'remote_id', 'remote_url', 'action']) {
      expect(stmt).toContain(col)
    }
  })

  it('schema.sql and schema-alter.sql agree on every table name they both define', () => {
    const tablesOf = (sql) =>
      new Set(
        parseStatements(sql)
          .map((s) => /^CREATE TABLE IF NOT EXISTS (\w+)/i.exec(s)?.[1])
          .filter(Boolean)
      )
    const fromSchema = tablesOf(schemaSql)
    const fromAlter = tablesOf(schemaAlterSql)
    // Every other CREATE TABLE in schema-alter.sql redefines a table schema.sql already created (the
    // richer crm_sends/issued_licenses/etc. definitions, kept for a schema-alter-only run against a
    // very old D1). operator_settings (task B6) is the one deliberate exception: a wholly new table
    // that has never existed anywhere else, so it is introduced directly in schema-alter.sql with
    // nothing to "agree" with in schema.sql.
    const ALTER_ONLY_NEW_TABLES = new Set([
      'operator_settings',
      'model_policy',
      'model_policy_history',
      'brain_policy',
      'brain_policy_history',
      'seat_usage_daily',
      'meeting_sessions',
      'meeting_claims',
      'meeting_aliases',
      'meeting_gaps',
      'meeting_transcript_chunks',
      'meeting_deliveries',
      'meeting_audit'
    ])
    for (const table of fromAlter) {
      if (ALTER_ONLY_NEW_TABLES.has(table)) continue
      expect(fromSchema.has(table)).toBe(true)
    }
  })
})

describe('resolveDatabaseName (pure resolver, section 9d "Environments")', () => {
  it('resolves the top-level d1_databases binding with no env', () => {
    const resolved = resolveDatabaseName(wranglerJsonc, null)
    expect(resolved.databaseName).toBe('metis-operator')
    // The deployed id lives only in wrangler.jsonc; assert its shape, never its value (AUDIT3-X4).
    expect(resolved.databaseId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  })

  it('resolves env.staging.d1_databases when --env staging is given', () => {
    const resolved = resolveDatabaseName(wranglerJsonc, 'staging')
    expect(resolved.databaseName).toBe('metis-operator-staging')
  })

  it('flags the staging placeholder database id so migrate.mjs refuses to run against it', () => {
    const resolved = resolveDatabaseName(wranglerJsonc, 'staging')
    expect(isPlaceholderDatabaseId(resolved.databaseId)).toBe(true)
    expect(isPlaceholderDatabaseId(resolveDatabaseName(wranglerJsonc, null).databaseId)).toBe(false)
    expect(isPlaceholderDatabaseId('11111111-1111-1111-1111-111111111111')).toBe(false)
  })

  it('throws for an env that does not exist in wrangler.jsonc', () => {
    expect(() => resolveDatabaseName(wranglerJsonc, 'nope')).toThrow(/no env/)
  })

  it('stripJsonComments removes // and block comments without touching string content', () => {
    const stripped = stripJsonComments('{\n  // a comment\n  "a": "http://not-a-comment", /* block */ "b": 1\n}')
    const parsed = JSON.parse(stripped)
    expect(parsed).toEqual({ a: 'http://not-a-comment', b: 1 })
  })
})

describe('schema-alter.sql integrations columns (task B2, operator/src/connectors/data.ts)', () => {
  it('adds every connector catalog column the Worker needs on the integrations table', () => {
    const alters = parseStatements(schemaAlterSql).filter((s) => /^ALTER TABLE integrations\b/i.test(s))
    const columns = [
      'auth_kind',
      'header_name',
      'transport',
      'mode',
      'allow_writes',
      'config_json',
      'tools_json',
      'last_test_json',
      'last_test_at',
      'notes'
    ]
    for (const col of columns) {
      expect(alters.some((s) => s.includes(`ADD COLUMN ${col} `) || s.trim().endsWith(`ADD COLUMN ${col}`))).toBe(true)
    }
  })

  it('defaults mode to brokered and allow_writes to 0, matching operator/src/connectors/data.ts', () => {
    const alters = parseStatements(schemaAlterSql).filter((s) => /^ALTER TABLE integrations\b/i.test(s))
    expect(alters.find((s) => s.includes('COLUMN mode'))).toMatch(/DEFAULT 'brokered'/)
    expect(alters.find((s) => s.includes('COLUMN allow_writes'))).toMatch(/DEFAULT 0/)
  })
})

describe('schema-alter.sql operator_settings table (task B6, operator/src/routes/settings-store.ts)', () => {
  it('creates operator_settings with exactly the four columns the settings store needs', () => {
    const stmt = parseStatements(schemaAlterSql).find((s) => /^CREATE TABLE IF NOT EXISTS operator_settings\b/i.test(s))
    expect(stmt).toBeTruthy()
    for (const col of [
      'key TEXT PRIMARY KEY',
      'value_json TEXT NOT NULL',
      'updated_at INTEGER NOT NULL',
      'updated_by TEXT NOT NULL'
    ]) {
      expect(stmt.replace(/\s+/g, ' ')).toContain(col)
    }
  })

  it('is IF NOT EXISTS, same as every other CREATE TABLE in either file (idempotency contract above)', () => {
    const stmt = parseStatements(schemaAlterSql).find((s) => /operator_settings/i.test(s) && /^CREATE TABLE/i.test(s))
    expect(stmt).toMatch(/^CREATE TABLE IF NOT EXISTS\b/i)
  })

  it('is never targeted by an ALTER TABLE statement (it has no additive columns, ever)', () => {
    const alters = parseStatements(schemaAlterSql).filter((s) => /^ALTER TABLE operator_settings\b/i.test(s))
    expect(alters).toHaveLength(0)
  })
})

describe('schema-alter.sql model_policy table (M2-0412, operator/src/model-policy.ts)', () => {
  it('creates model_policy with exactly the four columns the policy store needs', () => {
    const stmt = parseStatements(schemaAlterSql).find((s) => /^CREATE TABLE IF NOT EXISTS model_policy\b/i.test(s))
    expect(stmt).toBeTruthy()
    for (const col of [
      'id TEXT PRIMARY KEY',
      'policy_json TEXT NOT NULL',
      'updated_at INTEGER NOT NULL',
      'updated_by TEXT NOT NULL'
    ]) {
      expect(stmt.replace(/\s+/g, ' ')).toContain(col)
    }
  })

  it('is IF NOT EXISTS, same as every other CREATE TABLE in either file (idempotency contract above)', () => {
    const stmt = parseStatements(schemaAlterSql).find((s) => /model_policy/i.test(s) && /^CREATE TABLE/i.test(s))
    expect(stmt).toMatch(/^CREATE TABLE IF NOT EXISTS\b/i)
  })

  it('is never targeted by an ALTER TABLE statement (a policy write always replaces the whole row)', () => {
    const alters = parseStatements(schemaAlterSql).filter((s) => /^ALTER TABLE model_policy\b/i.test(s))
    expect(alters).toHaveLength(0)
  })
})

describe('schema-alter.sql seat_usage_daily table (G81, operator/src/usage-reconcile.ts)', () => {
  const statement = () =>
    parseStatements(schemaAlterSql).find((s) => /^CREATE TABLE IF NOT EXISTS seat_usage_daily\b/i.test(s))

  it('seat_usage_daily has exactly the seven columns and composite key', () => {
    const flat = (statement() ?? '').replace(/\s+/g, ' ')
    expect(flat).not.toBe('')
    const columns = [
      'device_id TEXT NOT NULL',
      'day INTEGER NOT NULL',
      'meter_id TEXT NOT NULL',
      'used INTEGER NOT NULL',
      'asks INTEGER NOT NULL',
      'unknown_asks INTEGER NOT NULL',
      'reconciled_at INTEGER NOT NULL'
    ]
    for (const col of [...columns, 'PRIMARY KEY (device_id, day, meter_id)']) expect(flat).toContain(col)
    expect(flat.match(/\b(?:TEXT|INTEGER)\b/g)).toHaveLength(columns.length)
    expect(flat).not.toMatch(/preview|prompt|model|cipher/i)
  })

  it('USAGE_MIGRATIONS mirrors the schema-alter.sql statement', () => {
    const norm = (t: string) => t.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim()
    expect(norm(USAGE_MIGRATIONS[0])).toBe(norm(statement() ?? ''))
  })
})

describe('speech broker additive schema (M2-0107)', () => {
  it('creates durable session reservations and one-use grants in both fresh and upgrade schemas', () => {
    for (const sql of [schemaSql, schemaAlterSql]) {
      const statements = parseStatements(sql)
      const sessions = statements.find((statement) => /^CREATE TABLE IF NOT EXISTS speech_sessions\b/i.test(statement))
      const grants = statements.find((statement) => /^CREATE TABLE IF NOT EXISTS speech_grants\b/i.test(statement))
      expect(sessions).toBeTruthy()
      expect(grants).toBeTruthy()
      for (const column of [
        'id TEXT PRIMARY KEY',
        'tenant_id TEXT NOT NULL',
        'audience TEXT NOT NULL',
        'license_jti TEXT NOT NULL',
        'device_id TEXT NOT NULL',
        'capture_generation INTEGER NOT NULL',
        'route_id TEXT NOT NULL',
        'model_id TEXT NOT NULL',
        'config_version TEXT NOT NULL',
        'language TEXT',
        'track_count INTEGER NOT NULL',
        'reserved_ms INTEGER NOT NULL',
        'settled_ms INTEGER NOT NULL',
        'budget_window_start INTEGER NOT NULL',
        'lease_expires_at INTEGER NOT NULL'
      ])
        expect(sessions?.replace(/\s+/g, ' ')).toContain(column)
      for (const column of [
        'token_hash TEXT NOT NULL UNIQUE',
        'session_id TEXT NOT NULL',
        'track TEXT NOT NULL',
        'capture_generation INTEGER NOT NULL',
        'route_id TEXT NOT NULL',
        'model_id TEXT NOT NULL',
        'config_version TEXT NOT NULL',
        'language TEXT',
        'expires_at INTEGER NOT NULL',
        'redeemed_at INTEGER',
        'revoked_at INTEGER'
      ])
        expect(grants?.replace(/\s+/g, ' ')).toContain(column)
      expect(grants).not.toMatch(/\btoken\s+TEXT\b/i)
      expect(grants).not.toMatch(/audio|transcript|content/i)
      expect(
        statements.some((statement) => /^CREATE INDEX IF NOT EXISTS speech_sessions_active_tenant\b/i.test(statement))
      ).toBe(true)
      expect(
        statements.some((statement) => /^CREATE INDEX IF NOT EXISTS speech_grants_session\b/i.test(statement))
      ).toBe(true)
    }
  })
})

describe('speech relay durable lifecycle schema (M2-0108)', () => {
  it('adds metadata-only relay streams and owner-reviewed route evidence to fresh and upgrade schemas', () => {
    expect(schemaSql).toContain('consented_tracks_json TEXT NOT NULL')
    const freshStatements = parseStatements(schemaSql)
    const upgradeStatements = parseStatements(schemaAlterSql)
    const freshSessions = freshStatements.find((statement) =>
      /^CREATE TABLE IF NOT EXISTS speech_sessions\b/i.test(statement)
    )
    expect(freshSessions?.replace(/\s+/g, ' ')).toContain('consented_tracks_json TEXT NOT NULL')
    expect(
      upgradeStatements.some((statement) =>
        /ALTER TABLE speech_sessions ADD COLUMN consented_tracks_json TEXT/.test(statement)
      )
    ).toBe(true)
    for (const sql of [schemaSql, schemaAlterSql]) {
      const statements = parseStatements(sql)
      const streams = statements.find((statement) => /^CREATE TABLE IF NOT EXISTS speech_streams\b/i.test(statement))
      const evidence = statements.find((statement) =>
        /^CREATE TABLE IF NOT EXISTS speech_route_evidence\b/i.test(statement)
      )
      const epochs = statements.find((statement) =>
        /^CREATE TABLE IF NOT EXISTS speech_capture_epochs\b/i.test(statement)
      )
      const sessions = statements.find((statement) => /^CREATE TABLE IF NOT EXISTS speech_sessions\b/i.test(statement))
      expect(streams).toBeTruthy()
      expect(evidence).toBeTruthy()
      expect(epochs).toBeTruthy()
      for (const column of [
        'session_id TEXT NOT NULL',
        'grant_id TEXT NOT NULL',
        'track TEXT NOT NULL',
        'stream_epoch INTEGER NOT NULL',
        'transport_attempted_at INTEGER',
        'opened_at INTEGER',
        'stop_requested_at INTEGER',
        'close_confirmed_at INTEGER',
        'settled_at INTEGER',
        'input_bytes INTEGER NOT NULL',
        'output_bytes INTEGER NOT NULL'
      ])
        expect(streams?.replace(/\s+/g, ' ')).toContain(column)
      for (const column of [
        'finish_requested_at INTEGER',
        'provider_complete_at INTEGER',
        'last_sequence INTEGER NOT NULL',
        'tail_status TEXT'
      ])
        expect(streams?.replace(/\s+/g, ' ')).toContain(column)
      for (const column of [
        'capture_generation INTEGER NOT NULL',
        'track TEXT NOT NULL',
        'last_epoch INTEGER NOT NULL',
        'expires_at INTEGER NOT NULL'
      ])
        expect(epochs?.replace(/\s+/g, ' ')).toContain(column)
      for (const column of [
        'evidence_key TEXT NOT NULL UNIQUE',
        'tenant_id TEXT NOT NULL',
        'audience TEXT NOT NULL',
        'deployment_id TEXT NOT NULL',
        'account_id TEXT NOT NULL',
        'gateway_id TEXT NOT NULL',
        'route_id TEXT NOT NULL',
        'model_id TEXT NOT NULL',
        'config_version TEXT NOT NULL',
        'policy_version TEXT NOT NULL',
        'implementation_revision TEXT NOT NULL',
        'reviewer_email TEXT NOT NULL',
        'evidence_refs_json TEXT NOT NULL',
        'expires_at INTEGER NOT NULL',
        'version INTEGER NOT NULL',
        'revoked_at INTEGER'
      ])
        expect(evidence?.replace(/\s+/g, ' ')).toContain(column)
      expect(streams).not.toMatch(/audio|transcript|content/i)
      expect(evidence).not.toMatch(/token\s+TEXT|secret\s+TEXT/i)
      expect(
        statements.some((statement) => /^CREATE INDEX IF NOT EXISTS speech_streams_active\b/i.test(statement))
      ).toBe(true)
      expect(
        statements.some((statement) => /^CREATE INDEX IF NOT EXISTS speech_evidence_lookup\b/i.test(statement))
      ).toBe(true)
    }
  })
})
