// Signs Métis identity tokens. The format is defined and verified by src/shared/metis-identity-token.ts; keep the two
// in step (vibeapps/app/test/handler.test.ts signs here and verifies there).

import { createHash, randomBytes, sign } from 'node:crypto'

export const AUDIENCE_DESKTOP = 'metis-desktop'
export const AUDIENCE_OPERATOR = 'metis-operator'
export const DESKTOP_TTL_SEC = 7 * 24 * 60 * 60
export const OPERATOR_TTL_SEC = 10 * 60

const b64url = (buf) => Buffer.from(buf).toString('base64url')

/** Same rule as metisKeyId(): first 16 characters of base64url(SHA-256(raw public key)). */
export function keyId(publicKeyRawB64url) {
  return b64url(createHash('sha256').update(Buffer.from(publicKeyRawB64url, 'base64url')).digest()).slice(0, 16)
}

export function signToken(secrets, claims) {
  const header = { alg: 'EdDSA', typ: 'JWT', kid: keyId(secrets.publicKeyRaw) }
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`
  const signature = sign(null, Buffer.from(input), secrets.privateKey)
  return `${input}.${b64url(signature)}`
}

/**
 * The two tokens one desktop sign-in produces: the session token the desktop keeps, and a short-lived enrolment
 * token it may present once to Operator. Both are bound to the sign-in's PKCE challenge.
 */
export function issueSignInTokens({ secrets, issuer, identity, trust, challenge, nowSec, randomId = defaultId }) {
  const base = {
    iss: issuer,
    sub: identity.id,
    email: identity.email,
    name: identity.name,
    tid: secrets.tenantId,
    trust,
    pkce: challenge,
    iat: nowSec
  }
  return {
    session: signToken(secrets, { ...base, aud: AUDIENCE_DESKTOP, exp: nowSec + DESKTOP_TTL_SEC, jti: randomId() }),
    enrollment: signToken(secrets, { ...base, aud: AUDIENCE_OPERATOR, exp: nowSec + OPERATOR_TTL_SEC, jti: randomId() })
  }
}

function defaultId() {
  return b64url(randomBytes(16))
}
