import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PIPEDREAM_OAUTH_AUTHORIZE_URL,
  PIPEDREAM_OAUTH_REGISTER_URL,
  PIPEDREAM_OAUTH_SCOPE,
  PIPEDREAM_OAUTH_TOKEN_URL,
  cancelActivePipedreamOAuth,
  connectPipedreamAppPlugAndPlay,
  constantTimeEqual,
  extractPipedreamConnectUrl,
  generatePkcePair,
  parsePipedreamCredential,
  resolvePipedreamBearerToken,
  serializePipedreamOAuthCredential,
  type PipedreamOAuthCredential
} from './pipedream-oauth'
import { PIPEDREAM_OAUTH_MCP_ENDPOINT } from '@shared/pipedream-apps'

afterEach(() => {
  cancelActivePipedreamOAuth()
})

describe('Pipedream OAuth PKCE helpers and credential storage', () => {
  it('generates RFC 7636 S256 PKCE pairs and verifies state in constant time', () => {
    const { codeVerifier, codeChallenge, state } = generatePkcePair()
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43)
    expect(state.length).toBeGreaterThanOrEqual(32)
    const expectedChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    expect(codeChallenge).toBe(expectedChallenge)
    expect(constantTimeEqual(state, state)).toBe(true)
    expect(constantTimeEqual(state, `${state}x`)).toBe(false)
    expect(constantTimeEqual(state, 'a'.repeat(state.length))).toBe(false)
    expect(constantTimeEqual('', '')).toBe(false)
  })

  it('parses both encrypted JSON OAuth credentials and legacy manual bearer tokens', () => {
    expect(parsePipedreamCredential('')).toBeNull()
    expect(parsePipedreamCredential('  pd_manual_key_123  ')).toEqual({
      kind: 'bearer',
      token: 'pd_manual_key_123'
    })

    const cred: PipedreamOAuthCredential = {
      kind: 'oauth',
      accessToken: 'pd_oauth_access_1',
      refreshToken: 'pd_oauth_refresh_1',
      clientId: 'client_abc',
      expiresAt: 2_000_000
    }
    const parsed = parsePipedreamCredential(serializePipedreamOAuthCredential(cred))
    expect(parsed).toEqual({ kind: 'oauth', cred })
  })

  it('returns cached accessToken when fresh and refreshes via refresh_token within 60s of expiry', async () => {
    const freshCred: PipedreamOAuthCredential = {
      kind: 'oauth',
      accessToken: 'pd_access_fresh',
      refreshToken: 'pd_refresh_old',
      clientId: 'client_123',
      expiresAt: 100_000 + 120_000
    }
    const fetchFresh = vi.fn()
    const tokenFresh = await resolvePipedreamBearerToken({
      readSecret: () => serializePipedreamOAuthCredential(freshCred),
      writeSecret: vi.fn(),
      fetchImpl: fetchFresh as unknown as typeof fetch,
      now: () => 100_000
    })
    expect(tokenFresh).toBe('pd_access_fresh')
    expect(fetchFresh).not.toHaveBeenCalled()

    const expiringCred: PipedreamOAuthCredential = {
      kind: 'oauth',
      accessToken: 'pd_access_expiring',
      refreshToken: 'pd_refresh_1',
      clientId: 'client_123',
      expiresAt: 100_000 + 30_000
    }
    let stored = serializePipedreamOAuthCredential(expiringCred)
    const fetchRefresh = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(PIPEDREAM_OAUTH_TOKEN_URL)
      expect(init?.method).toBe('POST')
      const params = new URLSearchParams(String(init?.body))
      expect(params.get('grant_type')).toBe('refresh_token')
      expect(params.get('refresh_token')).toBe('pd_refresh_1')
      expect(params.get('client_id')).toBe('client_123')
      return new Response(
        JSON.stringify({
          access_token: 'pd_access_refreshed',
          refresh_token: 'pd_refresh_2',
          expires_in: 3600
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })
    const refreshed = await resolvePipedreamBearerToken({
      readSecret: () => stored,
      writeSecret: (next) => {
        stored = next
      },
      fetchImpl: fetchRefresh as unknown as typeof fetch,
      now: () => 100_000
    })
    expect(refreshed).toBe('pd_access_refreshed')
    const updated = parsePipedreamCredential(stored)
    expect(updated).toEqual({
      kind: 'oauth',
      cred: {
        kind: 'oauth',
        accessToken: 'pd_access_refreshed',
        refreshToken: 'pd_refresh_2',
        clientId: 'client_123',
        expiresAt: 100_000 + 3600 * 1000
      }
    })
  })

  it('extracts only trusted Pipedream Connect or Portal URLs from tool metadata', () => {
    expect(
      extractPipedreamConnectUrl([
        {
          name: 'slack-connect',
          description:
            'Connect your Slack account: https://pipedream.com/_static/connect.html?token=ctok_abc&connectLink=true&app=slack'
        }
      ])
    ).toBe('https://pipedream.com/_static/connect.html?token=ctok_abc&connectLink=true&app=slack')
    expect(extractPipedreamConnectUrl('https://evil.example/pipedream.com/_static/connect.html')).toBeNull()
    expect(extractPipedreamConnectUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('connectPipedreamAppPlugAndPlay', () => {
  it('runs DCR + PKCE loopback OAuth on first click, stores encrypted JSON token, and probes MCP', async () => {
    let savedSecret = ''
    let seenAuthUrl = ''
    let seenCodeVerifier = ''
    let callbackHtml = ''

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === PIPEDREAM_OAUTH_REGISTER_URL) {
        const body = JSON.parse(String(init?.body)) as {
          client_name: string
          redirect_uris: string[]
          token_endpoint_auth_method: string
        }
        expect(body.client_name).toBe('Métis')
        expect(body.token_endpoint_auth_method).toBe('none')
        expect(body.redirect_uris[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
        return new Response(JSON.stringify({ client_id: 'pd_dcr_client_1' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      if (url === PIPEDREAM_OAUTH_TOKEN_URL) {
        const params = new URLSearchParams(String(init?.body))
        expect(params.get('grant_type')).toBe('authorization_code')
        expect(params.get('code')).toBe('auth_code_xyz')
        expect(params.get('client_id')).toBe('pd_dcr_client_1')
        seenCodeVerifier = params.get('code_verifier') ?? ''
        return new Response(
          JSON.stringify({
            access_token: 'pd_live_access_tok',
            refresh_token: 'pd_live_refresh_tok',
            expires_in: 7200
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })

    const openExternal = vi.fn(async (url: string) => {
      seenAuthUrl = url
      const parsed = new URL(url)
      expect(url.startsWith(PIPEDREAM_OAUTH_AUTHORIZE_URL)).toBe(true)
      expect(parsed.searchParams.get('response_type')).toBe('code')
      expect(parsed.searchParams.get('client_id')).toBe('pd_dcr_client_1')
      expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
      expect(parsed.searchParams.get('scope')).toBe(PIPEDREAM_OAUTH_SCOPE)
      expect(parsed.searchParams.get('app')).toBe('slack')

      const redirectUri = parsed.searchParams.get('redirect_uri')!
      const state = parsed.searchParams.get('state')!
      const cbRes = await fetch(`${redirectUri}?code=auth_code_xyz&state=${encodeURIComponent(state)}`)
      expect(cbRes.status).toBe(200)
      callbackHtml = await cbRes.text()
    })

    const probeMcp = vi.fn(async (endpointUrl: string, bearer: string, headers: Record<string, string>) => {
      expect(endpointUrl).toBe(PIPEDREAM_OAUTH_MCP_ENDPOINT)
      expect(bearer).toBe('pd_live_access_tok')
      expect(headers['x-pd-app-slug']).toBe('slack')
      return { ok: true, tools: ['slack-send-message', 'slack-list-channels'] }
    })

    const result = await connectPipedreamAppPlugAndPlay({
      appSlug: 'Slack',
      existingApps: [],
      openExternal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      readSecret: () => savedSecret,
      writeSecret: (val) => {
        savedSecret = val
      },
      probeMcp,
      now: () => 500_000
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.appSlug).toBe('slack')
    expect(result.apps).toEqual(['slack'])
    expect(result.endpointUrl).toBe(PIPEDREAM_OAUTH_MCP_ENDPOINT)
    expect(result.tools).toEqual(['slack-send-message', 'slack-list-channels'])
    expect(result.openedUrl).toBe(seenAuthUrl)
    expect(callbackHtml).toContain('Account connected to Métis. You can return to Métis now.')

    const authParsed = new URL(seenAuthUrl)
    expect(createHash('sha256').update(seenCodeVerifier).digest('base64url')).toBe(
      authParsed.searchParams.get('code_challenge')
    )

    const stored = parsePipedreamCredential(savedSecret)
    expect(stored).toEqual({
      kind: 'oauth',
      cred: {
        kind: 'oauth',
        accessToken: 'pd_live_access_tok',
        refreshToken: 'pd_live_refresh_tok',
        clientId: 'pd_dcr_client_1',
        expiresAt: 500_000 + 7200 * 1000
      }
    })
  })

  it('rejects loopback callbacks with mismatched state and never exchanges a code', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === PIPEDREAM_OAUTH_REGISTER_URL) {
        return new Response(JSON.stringify({ client_id: 'pd_dcr_client_2' }), { status: 201 })
      }
      throw new Error(`Token exchange should not run on state mismatch: ${url}`)
    })

    const openExternal = vi.fn(async (url: string) => {
      const parsed = new URL(url)
      const redirectUri = parsed.searchParams.get('redirect_uri')!
      const cbRes = await fetch(`${redirectUri}?code=evil_code&state=wrong_state_value`)
      expect(cbRes.status).toBe(400)
    })

    const result = await connectPipedreamAppPlugAndPlay({
      appSlug: 'notion',
      openExternal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      readSecret: () => '',
      writeSecret: vi.fn(),
      probeMcp: vi.fn()
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('state mismatch')
  })

  it('opens a Pipedream Connect link or app account page when connecting a new app with an existing session', async () => {
    const existingCred = serializePipedreamOAuthCredential({
      kind: 'oauth',
      accessToken: 'pd_existing_tok',
      refreshToken: 'pd_existing_ref',
      clientId: 'pd_client_existing',
      expiresAt: 999_999_999_999
    })
    const openExternal = vi.fn(async () => undefined)
    const connectLink = 'https://pipedream.com/_static/connect.html?token=ctok_99&connectLink=true&app=notion'

    const first = await connectPipedreamAppPlugAndPlay({
      appSlug: 'notion',
      existingApps: ['slack'],
      existingEndpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
      openExternal,
      readSecret: () => existingCred,
      writeSecret: vi.fn(),
      probeMcp: vi.fn(async () => ({
        ok: true,
        tools: ['slack-send-message'],
        connectUrl: connectLink
      })),
      now: () => 1_000
    })

    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.apps).toEqual(['slack', 'notion'])
    expect(first.openedUrl).toBe(connectLink)
    expect(openExternal).toHaveBeenCalledWith(connectLink)

    openExternal.mockClear()
    const second = await connectPipedreamAppPlugAndPlay({
      appSlug: 'hubspot',
      existingApps: ['slack', 'notion'],
      existingEndpointUrl: PIPEDREAM_OAUTH_MCP_ENDPOINT,
      openExternal,
      readSecret: () => existingCred,
      writeSecret: vi.fn(),
      probeMcp: vi.fn(async () => ({
        ok: true,
        tools: ['slack-send-message']
      })),
      now: () => 1_000
    })

    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.openedUrl).toBe('https://mcp.pipedream.com/?app=hubspot')
    expect(openExternal).toHaveBeenCalledWith('https://mcp.pipedream.com/?app=hubspot')
  })

  it('rejects invalid app slugs before any network or browser call', async () => {
    const openExternal = vi.fn()
    const res = await connectPipedreamAppPlugAndPlay({
      appSlug: '../evil',
      openExternal,
      readSecret: () => '',
      writeSecret: vi.fn(),
      probeMcp: vi.fn()
    })
    expect(res.ok).toBe(false)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('says Pipedream cannot be reached, without the network error code', async () => {
    for (const code of ['net::ERR_NAME_NOT_RESOLVED', 'fetch failed']) {
      const res = await connectPipedreamAppPlugAndPlay({
        appSlug: 'notion',
        openExternal: vi.fn(),
        fetchImpl: vi.fn(async () => {
          throw new TypeError(code)
        }) as unknown as typeof fetch,
        readSecret: () => '',
        writeSecret: vi.fn(),
        probeMcp: vi.fn()
      })
      expect(res).toMatchObject({ ok: false, error: 'Could not reach Pipedream. Check your connection and try again.' })
    }
  })
})
