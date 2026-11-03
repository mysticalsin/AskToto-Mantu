import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIN_SECRET_LENGTH, insecureHttpAllowed, startupConfigErrors, weakSecretReason } from './config-guard.mjs';

const STRONG = 'a'.repeat(48);
const PROXIED = { TRUST_PROXY: '1' };

function envExampleValue(name) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(path.join(here, '..', 'deploy', '.env.example'), 'utf8');
  const line = text.split('\n').find((l) => l.startsWith(`${name}=`));
  return line === undefined ? undefined : line.slice(name.length + 1);
}

describe('config-guard', () => {
  it('refuses to start with the admin token placeholder the docs used to ship (F-02)', () => {
    const errors = startupConfigErrors({ ...PROXIED, LICENSE_ADMIN_TOKEN: 'change-me-to-a-long-random-secret' });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^LICENSE_ADMIN_TOKEN is still the placeholder/);
  });

  it('refuses every change-me placeholder and short secret, for each guarded variable', () => {
    for (const name of ['LICENSE_ADMIN_TOKEN', 'METRICS_TOKEN', 'LICENSE_WEBHOOK_SECRET']) {
      assert.equal(startupConfigErrors({ ...PROXIED, [name]: 'change-me-too' }).length, 1, name);
      assert.equal(startupConfigErrors({ ...PROXIED, [name]: 'x'.repeat(MIN_SECRET_LENGTH - 1) }).length, 1, name);
      assert.deepEqual(startupConfigErrors({ ...PROXIED, [name]: STRONG }), [], name);
    }
  });

  it('accepts an openssl rand -hex 24 token and leaves unset secrets alone', () => {
    assert.equal(weakSecretReason('0123456789abcdef0123456789abcdef0123456789abcdef'), null);
    assert.deepEqual(startupConfigErrors({ ...PROXIED }), []);
    assert.deepEqual(startupConfigErrors({ ...PROXIED, LICENSE_ADMIN_TOKEN: '' }), []);
  });

  it('never accepts the admin token deploy/.env.example ships, whatever it is', () => {
    const shipped = envExampleValue('LICENSE_ADMIN_TOKEN');
    assert.notEqual(shipped, undefined, 'deploy/.env.example must still document LICENSE_ADMIN_TOKEN');
    // Empty means compose's ${LICENSE_ADMIN_TOKEN:?} refuses to start; anything else must fail the guard.
    if (shipped) assert.ok(weakSecretReason(shipped), `shipped example token ${JSON.stringify(shipped)} must be refused`);
  });

  it('refuses to start without a TLS proxy unless plain HTTP is explicitly allowed (F-03)', () => {
    const errors = startupConfigErrors({ LICENSE_ADMIN_TOKEN: STRONG });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /HTTPS is required/);
    assert.deepEqual(startupConfigErrors({ LICENSE_ADMIN_TOKEN: STRONG, TRUST_PROXY: 'true' }), []);
    assert.deepEqual(startupConfigErrors({ LICENSE_ADMIN_TOKEN: STRONG, ALLOW_INSECURE_HTTP: '1' }), []);
  });

  it('treats only 1/true as the insecure-HTTP opt-in', () => {
    assert.equal(insecureHttpAllowed({}), false);
    assert.equal(insecureHttpAllowed({ ALLOW_INSECURE_HTTP: 'yes' }), false);
    assert.equal(insecureHttpAllowed({ ALLOW_INSECURE_HTTP: '1' }), true);
    assert.equal(insecureHttpAllowed({ ALLOW_INSECURE_HTTP: 'true' }), true);
  });
});
