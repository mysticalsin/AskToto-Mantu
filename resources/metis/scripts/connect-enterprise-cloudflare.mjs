#!/usr/bin/env node
/**
 * connect-enterprise-cloudflare.mjs — one-command enterprise setup to connect Métis's single
 * company Cloudflare account for `@cf/cloudflare/clairic` (text + image OCR) and Workers AI.
 *
 * What it does (zero secrets in git or chat logs):
 *   1. Reads METIS_CLOUDFLARE_ACCOUNT_ID and METIS_CLOUDFLARE_API_TOKEN from env, macOS Keychain,
 *      or prompts securely (masked token input) in your local terminal.
 *   2. Runs a LIVE end-to-end `@cf/cloudflare/clairic` verification call (text + PNG image input)
 *      against Cloudflare Workers AI and prints the real latency and extracted fields.
 *   3. Stores both credentials securely in macOS Keychain (on darwin) so future builds embed
 *      them automatically without re-prompting.
 *   4. Generates the gitignored AES-256-GCM ciphertext blob `build/cloudflare-embed/key.json`
 *      via `scripts/embed-cloudflare-key.mjs`.
 *   5. If `~/Applications/Metis QA.app` is installed, copies the encrypted blob into
 *      `Contents/Resources/cloudflare-embed/key.json` and re-signs the QA app immediately so
 *      employees/testers can use `@cf/cloudflare/clairic` out of the box with zero setup.
 *
 * Usage:
 *   node scripts/connect-enterprise-cloudflare.mjs
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

// Tiny valid 1x1 PNG so the live Clairic probe verifies multimodal image + text acceptance.
const TEST_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function readKeychain(service) {
  if (process.platform !== 'darwin') return ''
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8'
    }).trim()
  } catch {
    return ''
  }
}

function saveKeychain(service, value) {
  if (process.platform !== 'darwin') return
  execFileSync('security', ['add-generic-password', '-U', '-a', 'metis-enterprise', '-s', service, '-w', value], {
    stdio: 'ignore'
  })
}

function ask(question, { silent = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (silent) {
      rl._writeToOutput = (str) => {
        if (str.includes(question)) process.stdout.write(question)
      }
    }
    rl.question(question, (answer) => {
      rl.close()
      if (silent) process.stdout.write('\n')
      resolve(answer.trim())
    })
  })
}

async function verifyClairicLive(accountId, token) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/cloudflare/clairic`
  const t0 = Date.now()
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      state: 'Métis Enterprise Q4 Renewal — Client: Mantu Group, ARR: EUR 420,000, Status: On Track.',
      images: [TEST_PNG_DATA_URI],
      reference_date: new Date().toISOString().slice(0, 10),
      fields: {
        client: { type: 'text', instructions: 'Client organization name' },
        arr_eur: { type: 'number', unit: 'EUR', instructions: 'Annual recurring revenue amount' },
        summary: { type: 'text', instructions: 'One-sentence factual summary' }
      }
    })
  })
  const elapsedMs = Date.now() - t0
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Cloudflare @cf/cloudflare/clairic returned HTTP ${res.status} (${elapsedMs}ms): ${text.slice(0, 300)}`)
  }
  const json = JSON.parse(text)
  if (json.success === false) {
    throw new Error(`Cloudflare @cf/cloudflare/clairic error (${elapsedMs}ms): ${JSON.stringify(json.errors ?? json).slice(0, 300)}`)
  }
  return { elapsedMs, result: json.result ?? json }
}

async function main() {
  console.log('\n=== Métis Enterprise Cloudflare (@cf/cloudflare/clairic) Setup ===')
  console.log('Single-account enterprise mode: employees never create their own Cloudflare accounts.\n')

  let accountId = (process.env.METIS_CLOUDFLARE_ACCOUNT_ID || readKeychain('METIS_CLOUDFLARE_ACCOUNT_ID')).trim()
  let token = (process.env.METIS_CLOUDFLARE_API_TOKEN || readKeychain('METIS_CLOUDFLARE_API_TOKEN')).trim()

  if (!accountId) {
    accountId = await ask('Cloudflare Account ID (32-char hex): ')
  } else {
    console.log(`Using Cloudflare Account ID (${accountId.slice(0, 4)}...${accountId.slice(-4)}) from env/Keychain.`)
  }
  if (!token) {
    token = await ask('Cloudflare API Token (Workers AI Run permission, hidden): ', { silent: true })
  } else {
    console.log('Using Cloudflare API Token from env/Keychain (value hidden).')
  }

  if (!/^[a-f0-9]{16,64}$/i.test(accountId)) {
    throw new Error('Invalid Cloudflare Account ID format.')
  }
  if (token.length < 20) {
    throw new Error('Cloudflare API Token looks too short (< 20 chars).')
  }

  console.log('\n1/4 Testing @cf/cloudflare/clairic LIVE (text + image multimodal extraction)...')
  const live = await verifyClairicLive(accountId, token)
  console.log(`PASS: @cf/cloudflare/clairic responded in ${live.elapsedMs} ms!`)
  console.log('Extracted sample:', JSON.stringify(live.result, null, 2).slice(0, 500))

  if (process.platform === 'darwin') {
    console.log('\n2/4 Saving credentials securely to macOS Keychain...')
    saveKeychain('METIS_CLOUDFLARE_ACCOUNT_ID', accountId)
    saveKeychain('METIS_CLOUDFLARE_API_TOKEN', token)
    console.log('PASS: Saved METIS_CLOUDFLARE_ACCOUNT_ID and METIS_CLOUDFLARE_API_TOKEN in Keychain.')
  }

  console.log('\n3/4 Generating AES-256-GCM encrypted blob (build/cloudflare-embed/key.json, gitignored)...')
  execFileSync(process.execPath, [join(repoRoot, 'scripts', 'embed-cloudflare-key.mjs')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      METIS_CLOUDFLARE_ACCOUNT_ID: accountId,
      METIS_CLOUDFLARE_API_TOKEN: token
    },
    stdio: 'inherit'
  })

  const blobSrc = join(repoRoot, 'build', 'cloudflare-embed', 'key.json')
  const qaApp = join(homedir(), 'Applications', 'Metis QA.app')
  if (process.platform === 'darwin' && existsSync(qaApp) && existsSync(blobSrc)) {
    console.log('\n4/4 Embedding encrypted blob into ~/Applications/Metis QA.app and re-signing...')
    const dstDir = join(qaApp, 'Contents', 'Resources', 'cloudflare-embed')
    mkdirSync(dstDir, { recursive: true })
    copyFileSync(blobSrc, join(dstDir, 'key.json'))
    execFileSync('codesign', ['--force', '--deep', '--sign', 'TotoWhisper Dev', qaApp], { stdio: 'inherit' })
    execFileSync('codesign', ['--verify', '--deep', '--strict', qaApp], { stdio: 'inherit' })
    console.log('PASS: ~/Applications/Metis QA.app now has the embedded enterprise Cloudflare @cf/cloudflare/clairic account!')
  } else {
    console.log('\n4/4 Encrypted blob ready at build/cloudflare-embed/key.json for the next Mac/Windows installer build.')
  }

  console.log('\nFor GitHub Actions / Windows & Mac enterprise installers, add these two repo secrets:')
  console.log('  - METIS_CLOUDFLARE_ACCOUNT_ID')
  console.log('  - METIS_CLOUDFLARE_API_TOKEN')
  console.log('All builds with METIS_EMBED_CLOUDFLARE_KEY=1 will ship @cf/cloudflare/clairic ready out of the box.\n')
}

main().catch((err) => {
  console.error(`\nERROR: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
