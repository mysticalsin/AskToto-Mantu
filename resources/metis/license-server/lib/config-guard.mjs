// Startup checks for the production entry point (server.mjs). createApp() stays permissive so tests
// and embedders can drive it over plain HTTP with short fixture tokens; these guards are what make a
// real deployment fail closed instead of serving with a guessable secret or over cleartext HTTP.

// Every placeholder deploy/.env.example has ever shipped starts with "change-me".
const PLACEHOLDER_RE = /^change-me/i;

// `openssl rand -hex 24` (what every doc recommends) yields 48 characters.
export const MIN_SECRET_LENGTH = 32;

// Secrets that gate something when set. Unset stays legal: it means the feature is off (admin routes
// 503, /metrics 404, webhook deliveries unsigned), which is already fail-closed.
const GUARDED_SECRETS = ['LICENSE_ADMIN_TOKEN', 'METRICS_TOKEN', 'LICENSE_WEBHOOK_SECRET'];

function flagOn(value) {
  return value === '1' || value === 'true';
}

/** Why `value` is unfit to guard anything, or null when it is acceptable. */
export function weakSecretReason(value) {
  if (PLACEHOLDER_RE.test(value)) return 'is still the placeholder from deploy/.env.example';
  if (value.length < MIN_SECRET_LENGTH) return `is shorter than ${MIN_SECRET_LENGTH} characters`;
  return null;
}

/** Plain HTTP is accepted only on an explicit, local-development opt-in. */
export function insecureHttpAllowed(env) {
  return flagOn(env.ALLOW_INSECURE_HTTP);
}

/** Every problem that must stop the server from starting; empty when the config is safe to serve. */
export function startupConfigErrors(env) {
  const errors = [];
  for (const name of GUARDED_SECRETS) {
    const value = env[name];
    if (!value) continue;
    const reason = weakSecretReason(value);
    if (reason) errors.push(`${name} ${reason}. Generate a real one with: openssl rand -hex 24`);
  }
  // The server listens on plain HTTP, so HTTPS can only ever be proven by a trusted TLS proxy's
  // X-Forwarded-Proto. Without TRUST_PROXY every request but /health would be refused: say so now.
  if (!insecureHttpAllowed(env) && !flagOn(env.TRUST_PROXY)) {
    errors.push(
      'HTTPS is required and this server does not terminate TLS itself: run it behind a TLS proxy ' +
        '(deploy/ Caddy stack, Fly) with TRUST_PROXY=1. For local development only, set ALLOW_INSECURE_HTTP=1.'
    );
  }
  return errors;
}
