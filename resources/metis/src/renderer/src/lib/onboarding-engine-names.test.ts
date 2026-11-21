/**
 * Tony: onboarding never names a speech engine, including the download step.
 * The welcome screen with the woman also has no speech-model message.
 * This fails while any product name is still in onboarding copy, i18n, or a rendered step.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readText } from '../test-helpers/read-text'
import { CloudSpeechCapabilitySchema } from '@shared/cloud-speech'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'
import { OnboardingDemoScene } from '../components/OnboardingDemoScene'
import { OnboardingAppearance } from '../components/OnboardingAppearance'
import { asrAssetsRowStatus, IDLE_ASR_STATUS } from './onboarding-setup-rows'
import { leanCloudRow } from './product-speech-onboarding'

const ROOT = join(__dirname, '../../../..')
const ENGINE =
  /\bparakeet\b|\bwhisper\b|apple speech|\bnemo\b|\btdt\b|\bdeepgram\b|nova-3|\bsoniox\b|\bsherpa\b/i

function quotedStrings(source: string): string[] {
  const out: string[] = []
  const re = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source))) out.push(match[2])
  return out
}

function filesUnder(dir: string, pred: (name: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      filesUnder(path, pred, out)
      continue
    }
    if (pred(name) && !/\.test\.|\.spec\./.test(name)) out.push(path)
  }
  return out
}

function surface(node: ReactNode): string {
  const html = renderToStaticMarkup(createElement('div', null, node))
  const attrs = [...html.matchAll(/\b(?:aria-label|alt|title|placeholder)="([^"]*)"/g)].map((hit) => hit[1])
  return `${attrs.join('\n')}\n${html.replace(/<[^>]+>/g, ' ')}`
}

function readyCloud(engine: 'cloudflare-nova3' | 'deepgram-nova3') {
  const routeId = engine === 'deepgram-nova3' ? 'deepgram-via-gateway' : 'workers-ai-nova3'
  const modelId = engine === 'deepgram-nova3' ? 'nova-3' : '@cf/deepgram/nova-3'
  return CloudSpeechCapabilitySchema.parse({
    disclosureVersion: 'cloud-speech-v1',
    selected: { engine, routeId, modelId },
    allowed: [{ engine, routeId, modelId }],
    ready: true,
    refusal: null
  })
}

describe('onboarding copy does not name a speech engine', () => {
  it('greps onboarding copy, i18n strings, and rendered screens', () => {
    const copyFiles = [
      ...filesUnder(join(ROOT, 'src/renderer/src/components'), (name) => /^Onboarding.*\.tsx$/.test(name)),
      ...filesUnder(join(ROOT, 'src/renderer/src/lib'), (name) => /^onboarding-.*\.ts$/.test(name)),
      join(ROOT, 'src/renderer/src/lib/product-speech-onboarding.ts')
    ]
    const i18nFiles = filesUnder(join(ROOT, 'src/renderer/src'), (name) => name === 'strings.ts')
    const hits: string[] = []
    for (const file of [...copyFiles, ...i18nFiles]) {
      const rel = relative(ROOT, file).replaceAll('\\', '/')
      quotedStrings(readText(file, 'utf8')).forEach((text, index) => {
        if (ENGINE.test(text)) hits.push(`${rel} string ${index}: ${text}`)
      })
    }

    const rendered: Record<string, string> = {
      welcome: surface(createElement(HeroWelcome, { onBegin: () => undefined })),
      example: surface(
        createElement(OnboardingDemoScene, {
          mode: 'general',
          onSetMode: () => undefined,
          onContinue: () => undefined
        })
      ),
      appearance: surface(
        createElement(OnboardingAppearance, {
          value: 'hide',
          locked: false,
          placement: 'top-center',
          placementLocked: false,
          onChange: () => undefined,
          onPlacementChange: () => undefined,
          onContinue: () => undefined
        })
      ),
      download: [
        asrAssetsRowStatus(IDLE_ASR_STATUS, 'parakeet').detail,
        asrAssetsRowStatus(
          { ready: false, status: 'downloading', progress: 0.4, label: 'Whisper base' },
          'whisper'
        ).detail,
        asrAssetsRowStatus(
          { ready: false, status: 'downloading', progress: 0.4, label: 'Apple Speech' },
          'apple'
        ).detail,
        asrAssetsRowStatus(
          { ready: false, status: 'downloading', progress: 0.4, label: 'sherpa-onnx-nemo-parakeet-tdt' },
          'parakeet'
        ).detail,
        leanCloudRow(readyCloud('cloudflare-nova3'), false, 'offered').detail,
        leanCloudRow(readyCloud('deepgram-nova3'), false, 'offered').detail
      ].join('\n')
    }
    for (const [step, text] of Object.entries(rendered)) {
      if (ENGINE.test(text)) hits.push(`rendered ${step}: ${text.replace(/\s+/g, ' ').slice(0, 180)}`)
    }
    expect(hits, hits.join('\n')).toEqual([])
    expect(rendered.welcome, 'The welcome screen with the woman has no speech-model message.').not.toMatch(
      /speech model/i
    )
  })
})
