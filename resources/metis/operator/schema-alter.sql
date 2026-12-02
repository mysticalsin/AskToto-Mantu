-- Additive columns/tables/indexes for an existing metis-operator D1.
-- Applied by operator/scripts/migrate.mjs, one statement at a time. "duplicate column name" and
-- "already exists" are expected and skipped; any other failure stops the run.

ALTER TABLE seats ADD COLUMN country TEXT;
ALTER TABLE seats ADD COLUMN city TEXT;
ALTER TABLE seats ADD COLUMN lat REAL;
ALTER TABLE seats ADD COLUMN lon REAL;
ALTER TABLE seats ADD COLUMN last_index_at INTEGER;

CREATE TABLE IF NOT EXISTS pulses (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  country TEXT,
  city TEXT,
  region TEXT
);

CREATE INDEX IF NOT EXISTS pulses_ts ON pulses(ts);
CREATE INDEX IF NOT EXISTS pulses_kind_ts ON pulses(kind, ts);

-- Carries every column asks/d1.ts/store.ts expects, so a schema-alter-only run against a very old
-- D1 (schema.sql never applied) still ends up with a usable crm_sends table. The ALTERs below are
-- then no-ops (duplicate column, skipped) on any D1 where this CREATE just ran for real.
CREATE TABLE IF NOT EXISTS crm_sends (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  connector TEXT NOT NULL,
  meeting_file TEXT,
  meeting_hash TEXT,
  last_error TEXT,
  retry_requested INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  remote_id TEXT,
  remote_url TEXT,
  action TEXT
);

CREATE INDEX IF NOT EXISTS crm_sends_ts ON crm_sends(ts);
CREATE INDEX IF NOT EXISTS crm_sends_status ON crm_sends(status);
CREATE INDEX IF NOT EXISTS crm_sends_device_retry ON crm_sends(device_id, retry_requested);

ALTER TABLE crm_sends ADD COLUMN meeting_hash TEXT;
ALTER TABLE crm_sends ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crm_sends ADD COLUMN latency_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crm_sends ADD COLUMN remote_id TEXT;
ALTER TABLE crm_sends ADD COLUMN remote_url TEXT;
ALTER TABLE crm_sends ADD COLUMN action TEXT;

ALTER TABLE seats ADD COLUMN hostname TEXT;
ALTER TABLE seats ADD COLUMN sso_email TEXT;
ALTER TABLE seats ADD COLUMN license TEXT;
ALTER TABLE seats ADD COLUMN approval TEXT;
ALTER TABLE seats ADD COLUMN license_jti TEXT;
ALTER TABLE seats ADD COLUMN region TEXT;
ALTER TABLE pulses ADD COLUMN region TEXT;

CREATE INDEX IF NOT EXISTS seats_last_seen ON seats(last_seen);

CREATE TABLE IF NOT EXISTS issued_licenses (
  jti TEXT PRIMARY KEY,
  last4 TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  days INTEGER NOT NULL,
  iat INTEGER NOT NULL,
  exp INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT
);

CREATE INDEX IF NOT EXISTS issued_licenses_exp ON issued_licenses(exp);
CREATE INDEX IF NOT EXISTS issued_licenses_created ON issued_licenses(created_at);

ALTER TABLE issued_licenses ADD COLUMN group_id TEXT;
ALTER TABLE issued_licenses ADD COLUMN tier TEXT;
ALTER TABLE issued_licenses ADD COLUMN member TEXT;
ALTER TABLE issued_licenses ADD COLUMN activated_device TEXT;
ALTER TABLE issued_licenses ADD COLUMN activated_at INTEGER;

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT,
  device_id TEXT,
  country TEXT,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_kind_ts ON events(kind, ts);
CREATE INDEX IF NOT EXISTS events_device_ts ON events(device_id, ts);

CREATE TABLE IF NOT EXISTS vault_keys (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  last4 TEXT NOT NULL,
  cipher TEXT NOT NULL,
  iv TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  rotated_at INTEGER,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS vault_keys_provider_status ON vault_keys(provider, status);

ALTER TABLE asks ADD COLUMN question_type TEXT;
ALTER TABLE asks ADD COLUMN path_tag TEXT;

ALTER TABLE audit ADD COLUMN request_id TEXT;
ALTER TABLE audit ADD COLUMN route TEXT;

CREATE INDEX IF NOT EXISTS audit_actor_ts ON audit(actor, ts);
CREATE INDEX IF NOT EXISTS proposals_status_created ON proposals(status, created_at);
CREATE INDEX IF NOT EXISTS packs_skill_pushed ON packs(skill_id, pushed_at);
CREATE INDEX IF NOT EXISTS nonces_ts ON nonces(ts);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_pulse_at INTEGER NOT NULL,
  ended_at INTEGER,
  pulses INTEGER NOT NULL DEFAULT 0,
  asks INTEGER NOT NULL DEFAULT 0,
  recaps INTEGER NOT NULL DEFAULT 0,
  country TEXT,
  city TEXT,
  os TEXT,
  app_version TEXT
);

CREATE INDEX IF NOT EXISTS sessions_device_started ON sessions(device_id, started_at);
CREATE INDEX IF NOT EXISTS sessions_last_pulse ON sessions(last_pulse_at);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tier TEXT NOT NULL,
  notes TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL,
  member TEXT NOT NULL,
  kind TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  added_by TEXT,
  PRIMARY KEY (group_id, member)
);

CREATE INDEX IF NOT EXISTS group_members_member ON group_members(member);

CREATE TABLE IF NOT EXISTS tiers (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  entitlements_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  base_url TEXT,
  cipher TEXT,
  iv TEXT,
  last4 TEXT,
  scope_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  rotated_at INTEGER,
  revoked_at INTEGER,
  last_used_at INTEGER,
  uses INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS integration_grants (
  id TEXT PRIMARY KEY,
  integration_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS integration_grants_integration_ts ON integration_grants(integration_id, ts);

-- Connector catalog additive columns (task B2). Kept out of the CREATE TABLE above on purpose: that
-- statement mirrors schema.sql's original integrations table, and these columns are additive-only. Owned
-- by operator/src/connectors/data.ts (INTEGRATION_ALTERS), not d1.ts/store.ts.
ALTER TABLE integrations ADD COLUMN auth_kind TEXT;
ALTER TABLE integrations ADD COLUMN header_name TEXT;
ALTER TABLE integrations ADD COLUMN transport TEXT;
ALTER TABLE integrations ADD COLUMN mode TEXT NOT NULL DEFAULT 'brokered';
ALTER TABLE integrations ADD COLUMN allow_writes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE integrations ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE integrations ADD COLUMN tools_json TEXT;
ALTER TABLE integrations ADD COLUMN last_test_json TEXT;
ALTER TABLE integrations ADD COLUMN last_test_at INTEGER;
ALTER TABLE integrations ADD COLUMN notes TEXT;

-- Operator settings key/value store (task B6, plan 3.7b law 3 and 6.11 "Value"): hourly rate,
-- currency, per-seat daily token budget, density, reduced motion. One row per key. A wholly new
-- table (not a redefinition of an existing one, unlike the CREATE TABLEs above it in this file), so
-- it has no counterpart in schema.sql - see migrate.contract.test.ts's "agree on every table name"
-- test for the documented exception. Owned by operator/src/routes/settings-store.ts, never pruned
-- by retention.ts.
CREATE TABLE IF NOT EXISTS operator_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Fleet model policy (M2-0412): one row (id='fleet'), the owner's provider+model per capability.
-- A wholly new table, same documented exception as operator_settings above (migrate.contract.test.ts).
-- Owned by operator/src/model-policy.ts. `updated_at` doubles as the version a client compares its
-- cache against. Never pruned by retention.ts (a policy has no natural expiry).
CREATE TABLE IF NOT EXISTS model_policy (
  id TEXT PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Every saved fleet model policy, append-only, so an older version can be read back and re-applied.
CREATE TABLE IF NOT EXISTS model_policy_history (
  version INTEGER PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

-- Fleet brain policy (enterprise plan S4): one row (id='fleet'), the owner's decisions on what the second brain may
-- keep. A wholly new table, same documented exception as model_policy above. Owned by operator/src/brain-policy.ts.
CREATE TABLE IF NOT EXISTS brain_policy (
  id TEXT PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Every saved brain policy, append-only, so an older version can be read back.
CREATE TABLE IF NOT EXISTS brain_policy_history (
  version INTEGER PRIMARY KEY,
  policy_json TEXT NOT NULL,
  updated_by TEXT NOT NULL
);

-- M2-0107 durable speech reservations/grants; intentionally metadata-only, never audio or transcripts.
CREATE TABLE IF NOT EXISTS speech_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  license_jti TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capture_generation INTEGER NOT NULL CHECK (capture_generation > 0),
  route_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  config_version TEXT NOT NULL,
  language TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'cancelled', 'expired')),
  track_count INTEGER NOT NULL CHECK (track_count BETWEEN 1 AND 2),
  reserved_ms INTEGER NOT NULL CHECK (reserved_ms >= 0),
  settled_ms INTEGER NOT NULL DEFAULT 0 CHECK (settled_ms >= 0),
  budget_window_start INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  grant_expires_at INTEGER NOT NULL,
  lease_expires_at INTEGER NOT NULL,
  license_expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS speech_sessions_active_tenant ON speech_sessions(tenant_id, audience, status, lease_expires_at);
CREATE INDEX IF NOT EXISTS speech_sessions_budget ON speech_sessions(tenant_id, audience, budget_window_start);
CREATE INDEX IF NOT EXISTS speech_sessions_principal ON speech_sessions(license_jti, device_id, status);

-- M2-0108 additive authority/lifecycle fields; duplicate-column errors are ignored by migrate.mjs for fresh installs.
ALTER TABLE speech_sessions ADD COLUMN consent_issued_at INTEGER;
ALTER TABLE speech_sessions ADD COLUMN consent_expires_at INTEGER;
ALTER TABLE speech_sessions ADD COLUMN consented_tracks_json TEXT;
ALTER TABLE speech_sessions ADD COLUMN policy_version TEXT;
ALTER TABLE speech_sessions ADD COLUMN implementation_revision TEXT;
ALTER TABLE speech_sessions ADD COLUMN route_evidence_id TEXT;
ALTER TABLE speech_sessions ADD COLUMN evidence_expires_at INTEGER;
ALTER TABLE speech_sessions ADD COLUMN stop_requested_at INTEGER;
ALTER TABLE speech_sessions ADD COLUMN terminal_at INTEGER;
ALTER TABLE speech_sessions ADD COLUMN terminal_reason TEXT CHECK (terminal_reason IN ('normal', 'cancelled', 'lease-expired', 'upstream-error', 'client-disconnected', 'limit', 'revoked', 'unknown'));

CREATE TABLE IF NOT EXISTS speech_grants (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  license_jti TEXT NOT NULL,
  device_id TEXT NOT NULL,
  track TEXT NOT NULL CHECK (track IN ('microphone', 'system')),
  capture_generation INTEGER NOT NULL CHECK (capture_generation > 0),
  route_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  config_version TEXT NOT NULL,
  language TEXT,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  redeemed_at INTEGER,
  revoked_at INTEGER,
  UNIQUE(session_id, track)
);

CREATE INDEX IF NOT EXISTS speech_grants_session ON speech_grants(session_id, revoked_at, redeemed_at);
CREATE INDEX IF NOT EXISTS speech_grants_principal ON speech_grants(tenant_id, audience, license_jti, device_id);

CREATE TABLE IF NOT EXISTS speech_capture_epochs (
  tenant_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  license_jti TEXT NOT NULL,
  device_id TEXT NOT NULL,
  capture_generation INTEGER NOT NULL CHECK (capture_generation > 0),
  track TEXT NOT NULL CHECK (track IN ('microphone', 'system')),
  last_epoch INTEGER NOT NULL CHECK (last_epoch > 0),
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, audience, license_jti, device_id, capture_generation, track)
);
CREATE INDEX IF NOT EXISTS speech_capture_epochs_expiry ON speech_capture_epochs(tenant_id, audience, expires_at);

ALTER TABLE speech_grants ADD COLUMN stream_epoch INTEGER NOT NULL DEFAULT 1 CHECK (stream_epoch > 0);

-- M2-0108 durable relay close/settlement state and owner-reviewed evidence references.
CREATE TABLE IF NOT EXISTS speech_streams (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  grant_id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  license_jti TEXT NOT NULL,
  device_id TEXT NOT NULL,
  track TEXT NOT NULL CHECK (track IN ('microphone', 'system')),
  capture_generation INTEGER NOT NULL CHECK (capture_generation > 0),
  stream_epoch INTEGER NOT NULL CHECK (stream_epoch > 0),
  route_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  config_version TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  implementation_revision TEXT NOT NULL,
  transport_attempted_at INTEGER,
  opened_at INTEGER,
  stop_requested_at INTEGER,
  finish_requested_at INTEGER,
  provider_complete_at INTEGER,
  close_confirmed_at INTEGER,
  settled_at INTEGER,
  input_bytes INTEGER NOT NULL DEFAULT 0 CHECK (input_bytes >= 0),
  input_messages INTEGER NOT NULL DEFAULT 0 CHECK (input_messages >= 0),
  output_bytes INTEGER NOT NULL DEFAULT 0 CHECK (output_bytes >= 0),
  output_messages INTEGER NOT NULL DEFAULT 0 CHECK (output_messages >= 0),
  last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  tail_status TEXT CHECK (tail_status IN ('complete', 'incomplete')),
  terminal_reason TEXT CHECK (terminal_reason IN ('normal', 'cancelled', 'lease-expired', 'upstream-error', 'client-disconnected', 'limit', 'revoked', 'unknown')),
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, track, stream_epoch)
);
CREATE INDEX IF NOT EXISTS speech_streams_active ON speech_streams(tenant_id, audience, session_id, close_confirmed_at);
CREATE INDEX IF NOT EXISTS speech_streams_principal ON speech_streams(license_jti, device_id, transport_attempted_at, close_confirmed_at);

CREATE TABLE IF NOT EXISTS speech_route_evidence (
  id TEXT PRIMARY KEY,
  evidence_key TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  audience TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  gateway_id TEXT NOT NULL,
  route_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  config_version TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  implementation_revision TEXT NOT NULL,
  reviewer_email TEXT NOT NULL,
  imported_by TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS speech_evidence_lookup ON speech_route_evidence(tenant_id, audience, deployment_id, route_id, config_version, implementation_revision, expires_at, revoked_at);

-- Zero-config reporting enrolment (Métis 2.12, ticket O02). Additive and idempotent.
-- `enroll_tokens`: revocable, enrolment-scope-only credentials embedded in release builds. Only the SHA-256
-- of the secret is stored; the once-shown token string never is. `channel` is release | qa | staging and a
-- token is honoured only by the Worker of the same channel. `tier` is always `reporting`.
CREATE TABLE IF NOT EXISTS enroll_tokens (
  kid TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  channel TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'reporting',
  license_days INTEGER NOT NULL DEFAULT 30,
  max_devices INTEGER NOT NULL DEFAULT 5000,
  daily_cap INTEGER NOT NULL DEFAULT 500,
  enrolled_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT,
  revoke_reason TEXT
);

-- `enrollments`: one row per minted auto-enrolment licence (sso, token or renew). `sso_oid_hash` is
-- sha256(oid || OPERATOR_INGEST_SECRET), never the raw directory object id. Never stores an IP.
CREATE TABLE IF NOT EXISTS enrollments (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  method TEXT NOT NULL,
  token_kid TEXT,
  sso_oid_hash TEXT,
  sso_email TEXT,
  license_jti TEXT NOT NULL,
  supersedes TEXT,
  created_at INTEGER NOT NULL,
  app_version TEXT,
  os TEXT
);

CREATE INDEX IF NOT EXISTS enrollments_device ON enrollments(device_id, created_at);
CREATE INDEX IF NOT EXISTS enrollments_token ON enrollments(token_kid, created_at);
CREATE INDEX IF NOT EXISTS enrollments_oid ON enrollments(sso_oid_hash);

-- Zero-config reporting enrolment (Métis 2.12, ticket O02). `origin` NULL = admin-issued (every existing
-- row), otherwise 'sso-enroll' | 'token-enroll'. `supersedes` is the jti this licence replaces; it is
-- revoked only after this one binds to the device through a heartbeat.
ALTER TABLE issued_licenses ADD COLUMN origin TEXT;
ALTER TABLE issued_licenses ADD COLUMN supersedes TEXT;
ALTER TABLE seats ADD COLUMN enroll_method TEXT;
ALTER TABLE seats ADD COLUMN sso_verified_email TEXT;

-- Métis 2.12 (G81): per-seat daily managed-token usage, recomputed from `asks` by the nightly cron and the admin
-- reconcile route (operator/src/usage-reconcile.ts). A wholly new table, same documented exception as operator_settings
-- above (migrate.contract.test.ts). Counts only: never a prompt, preview or model. Not pruned by retention.ts.
-- WRITTEN, NOT APPLIED: the owner runs `npm run migrate:operator`; until then reconcile answers 503 `not migrated`.
CREATE TABLE IF NOT EXISTS seat_usage_daily (
  device_id TEXT NOT NULL,
  day INTEGER NOT NULL,
  meter_id TEXT NOT NULL,
  used INTEGER NOT NULL,
  asks INTEGER NOT NULL,
  unknown_asks INTEGER NOT NULL,
  reconciled_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, day, meter_id)
);

-- Métis 2.12 (CAP-41, ticket CAP41-A): meeting-participant note-taker, one-active-bot claim/lease protocol
-- (operator/src/meeting-claims.ts). Wholly new tables, same documented exception as seat_usage_daily above
-- (migrate.contract.test.ts). Content-free except the sealed BLOB columns: transcript text, delivery packages and the
-- join URL are sealed by the caller before they reach D1; meeting_audit never holds a name, URL, transcript text or e-mail address
-- (actors are claim ids or a keyed hash; rows older than the audit retention are deleted by the nightly sweep).
-- Design note: CAP-41 tables are meant for a PER-REGION D1 database (EU orgs in an EU-jurisdiction database, section 4.7);
-- this block is the schema for whichever database the CAP-41 routes bind to.
-- WRITTEN, NOT APPLIED: the owner runs `npm run migrate:operator`; until then nothing reads or writes these tables.
CREATE TABLE IF NOT EXISTS meeting_sessions (
  meeting_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('meet','teams','zoom')),
  org_id TEXT NOT NULL,
  region TEXT NOT NULL CHECK (region IN ('eu','us')),
  state TEXT NOT NULL CHECK (state IN ('scheduled','active','ended','deleted')),
  active_claim_id TEXT,
  last_claim_id TEXT,
  lease_epoch INTEGER NOT NULL DEFAULT 0,
  lease_expires_at INTEGER NOT NULL DEFAULT 0,
  scheduled_start_at INTEGER,
  scheduled_end_at INTEGER,
  started_at INTEGER,
  in_meeting_at INTEGER,
  ended_at INTEGER,
  objected_at INTEGER,
  summary_ready_at INTEGER,
  retention_days INTEGER NOT NULL DEFAULT 30,
  retention_until INTEGER,
  join_url_sealed BLOB,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS meeting_sessions_lease ON meeting_sessions (state, lease_expires_at);

CREATE INDEX IF NOT EXISTS meeting_sessions_ending ON meeting_sessions (state, active_claim_id, scheduled_end_at);
CREATE INDEX IF NOT EXISTS meeting_sessions_retention ON meeting_sessions (retention_until);

CREATE INDEX IF NOT EXISTS meeting_sessions_org ON meeting_sessions (org_id, active_claim_id);

CREATE TABLE IF NOT EXISTS meeting_claims (
  claim_id TEXT PRIMARY KEY,
  meeting_key TEXT NOT NULL REFERENCES meeting_sessions(meeting_key),
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_organizer INTEGER NOT NULL DEFAULT 0,
  intent_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('standby','active','released','lost','revoked')),
  delivery TEXT NOT NULL CHECK (delivery IN ('email','vault','both','none')),
  withdrawn_at INTEGER,
  UNIQUE (meeting_key, org_id, user_id)
);

CREATE INDEX IF NOT EXISTS meeting_claims_rank ON meeting_claims (meeting_key, status, is_organizer DESC, intent_at, user_id);

CREATE TABLE IF NOT EXISTS meeting_aliases (
  alias_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  meeting_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (alias_key, org_id)
);

CREATE TABLE IF NOT EXISTS meeting_gaps (
  meeting_key TEXT NOT NULL,
  from_at INTEGER NOT NULL,
  to_at INTEGER,
  reason TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS meeting_gaps_key ON meeting_gaps (meeting_key, to_at);

CREATE TABLE IF NOT EXISTS meeting_transcript_chunks (
  meeting_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  speaker TEXT,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  text_sealed BLOB NOT NULL,
  PRIMARY KEY (meeting_key, org_id, lease_epoch, seq)
);

CREATE TABLE IF NOT EXISTS meeting_deliveries (
  meeting_key TEXT NOT NULL,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','vault')),
  status TEXT NOT NULL CHECK (status IN ('pending','sent','pulled','failed')),
  package_sealed BLOB,
  package_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (meeting_key, org_id, user_id, channel)
);

CREATE TABLE IF NOT EXISTS meeting_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_key TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS meeting_audit_key ON meeting_audit (meeting_key, at);

CREATE INDEX IF NOT EXISTS meeting_audit_at ON meeting_audit (at);

CREATE INDEX IF NOT EXISTS meeting_deliveries_pkg ON meeting_deliveries (package_id);

CREATE TABLE IF NOT EXISTS feedback_reports (
  id TEXT PRIMARY KEY, device_id TEXT NOT NULL, license_jti TEXT, received_at INTEGER NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, app_version TEXT NOT NULL, platform TEXT NOT NULL,
  arch TEXT NOT NULL, os_version TEXT NOT NULL, crash_json TEXT,
  status TEXT NOT NULL DEFAULT 'new',            -- new | validated | rejected | ticketed
  severity INTEGER, owner_title TEXT, owner_note TEXT, decided_at INTEGER,
  ticket_id INTEGER, ticket_url TEXT, ticket_error TEXT, purge_after INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS feedback_reports_status ON feedback_reports(status, received_at);
CREATE TABLE IF NOT EXISTS feedback_blobs (
  report_id TEXT NOT NULL, kind TEXT NOT NULL,   -- diagnostics | screenshot
  body TEXT NOT NULL, bytes INTEGER NOT NULL, purge_after INTEGER NOT NULL, PRIMARY KEY (report_id, kind));
