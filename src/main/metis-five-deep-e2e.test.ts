import { afterAll, describe, expect, it } from 'vitest'
import type { BrainRead } from '@shared/brain'
import {
  clearOntologyCache,
  compileBrainOntology,
  recallBrainHindsight,
  retainBrainHindsightFact,
  shutdownOntologyEngine
} from './brain/ontology-engine'
import { mergeJournalIntoDraft } from './features/meetings/journal-merge'
import type { JournalRecord } from './features/meetings/journal-reader'
import { composeSavedMeeting } from './features/meetings/compose-saved-meeting'
import { syncRenamedClustersInRecap } from './features/meetings/transcript-format'
import { isGarbledOcrText } from './features/screen-ocr/host'
import { groundScreenAsk, createScreenTextMemory } from './features/screen-ocr/screen-ask'
import { pauseReason, type ReaderSignals } from './features/screen-ocr/constant-reader'
import { stableTranscriptTail } from './llm/shared'
import { createLiveSpeakerSpool } from './live-speaker-spool'
import { refineLiveSavedSpeakersWithPyAnnote } from './speaker-post-stop-refine'
import { applyTermCorrector, compileTermCorrector } from '@shared/asr-term-corrector'
import { computeLowResourceProfile } from '@shared/device-budget'
import { tagAsDemo } from '@shared/demo-guard'
import { collapseRepeatedPhrase, isNonSpeechLine } from '@shared/transcript-filter'
import { isLoopbackBleed, themEchoIsLive } from '@shared/transcript-quality'
import { classifyTurn } from '@shared/turn-triggers'
import { DEFAULT_SETTINGS, type TranscriptLine } from '@shared/ipc'

function makeMultilingualBrain(): BrainRead {
  return {
    index: {
      schema_version: 2,
      revision: 11,
      ingested: {
        '2026-10-12-globalbank-q4.md': { at: 1, ok: true },
        '2026-10-15-tokyo-security.md': { at: 2, ok: true },
        '2026-10-16-shanghai-infra.md': { at: 3, ok: true },
        '2026-10-17-nordic-db.md': { at: 4, ok: true },
        '2026-10-18-warsaw-data.md': { at: 5, ok: true },
        '2026-10-20-secret-board.md': { at: 6, ok: true }
      }
    },
    graph: {
      nodes: [
        { id: 'person:elena-rostova', type: 'person', label: 'Elena Rostova' },
        { id: 'person:kenta-tanaka', type: 'person', label: '田中健太' },
        { id: 'person:wei-chen', type: 'person', label: '陈伟' },
        { id: 'person:aleksei-sokolov', type: 'person', label: 'Алексей Соколов' },
        { id: 'person:lukasz-kowalski', type: 'person', label: 'Łukasz Kowalski' },
        { id: 'deal:project-phoenix', type: 'deal', label: 'Project Phoenix' }
      ],
      edges: []
    },
    people: [
      {
        schema_version: 2,
        id: 'person:elena-rostova',
        aliases: ['Elena'],
        name: 'Elena Rostova',
        role: 'VP Finance',
        meetings: [{ file: '2026-10-12-globalbank-q4.md', date: '2026-10-12', title: 'GlobalBank Q4 Review' }],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-10-12-globalbank-q4.md',
            kind: 'decision',
            statement: 'Approved Q4 cloud migration budget of 1.2M EUR'
          }
        ],
        commitments: [
          {
            meeting: '2026-10-12-globalbank-q4.md',
            text: 'Deliver SOC2 compliance sign-off',
            owner: 'Elena Rostova',
            due: '2026-11-15',
            status: 'open'
          }
        ]
      },
      {
        schema_version: 2,
        id: 'person:kenta-tanaka',
        aliases: ['Kenta Tanaka'],
        name: '田中健太',
        role: 'Security Lead',
        meetings: [{ file: '2026-10-15-tokyo-security.md', date: '2026-10-15', title: 'TokyoCloud Security Sync' }],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-10-15-tokyo-security.md',
            kind: 'decision',
            statement: '田中健太がゼロトラスト暗号鍵ローテーションを承認した'
          }
        ],
        commitments: []
      },
      {
        schema_version: 2,
        id: 'person:wei-chen',
        aliases: ['Wei Chen'],
        name: '陈伟',
        role: 'Infrastructure Director',
        meetings: [{ file: '2026-10-16-shanghai-infra.md', date: '2026-10-16', title: 'Shanghai Infrastructure Plan' }],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-10-16-shanghai-infra.md',
            kind: 'decision',
            statement: '陈伟确认基础设施升级在十一月上线'
          }
        ],
        commitments: []
      },
      {
        schema_version: 2,
        id: 'person:aleksei-sokolov',
        aliases: ['Aleksei Sokolov'],
        name: 'Алексей Соколов',
        role: 'Platform Architect',
        meetings: [{ file: '2026-10-17-nordic-db.md', date: '2026-10-17', title: 'NordicFin Cluster Review' }],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-10-17-nordic-db.md',
            kind: 'decision',
            statement: 'Алексей Соколов завершил аудит отказоустойчивости кластера'
          }
        ],
        commitments: []
      },
      {
        schema_version: 2,
        id: 'person:lukasz-kowalski',
        aliases: ['Lukasz Kowalski'],
        name: 'Łukasz Kowalski',
        role: 'Delivery Lead',
        meetings: [{ file: '2026-10-18-warsaw-data.md', date: '2026-10-18', title: 'Warsaw Data Rollout' }],
        quotes: [],
        stance_trail: [
          {
            meeting: '2026-10-18-warsaw-data.md',
            kind: 'decision',
            statement: 'Łukasz Kowalski potwierdził harmonogram wdrożenia'
          }
        ],
        commitments: []
      }
    ],
    accounts: [],
    deals: [
      {
        schema_version: 2,
        id: 'deal:project-phoenix',
        aliases: ['Phoenix'],
        name: 'Project Phoenix',
        stage: 'confidential',
        meetings: [{ file: '2026-10-20-secret-board.md', date: '2026-10-20', title: 'Confidential Board Review' }],
        risks: [
          {
            meeting: '2026-10-20-secret-board.md',
            text: 'Project Phoenix secret M&A takeover valuation 450M EUR'
          }
        ]
      }
    ],
    topics: [],
    vocabulary: [],
    briefs: []
  } as unknown as BrainRead
}

describe('Métis 5 Deep End-to-End Feature Verifications (Hindsight 72-Lang, Crash Journal, Dictation/Echo, Screen OCR/Privacy, 2c/4GB Lifecycle)', () => {
  afterAll(() => {
    clearOntologyCache()
    shutdownOntologyEngine()
  })

  it('E2E 1: Hindsight Biomimetic Memory recalls CJK/Cyrillic/Polish facts, redacts secrets, survives daemon restart, and blocks confidential leaks', async () => {
    const partition = 'test-e2e-hindsight-72lang'
    const confidential = new Set(['2026-10-20-secret-board.md'])
    const compiled = await compileBrainOntology(partition, makeMultilingualBrain(), { writeGen: 7, confidential })
    expect(compiled.ok).toBe(true)

    // Non-Latin queries work end-to-end in Rust Hindsight + TS parity (including space-free Japanese/Chinese!)
    const jp = await recallBrainHindsight(partition, '田中健太の暗号鍵ローテーション', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(jp?.ok).toBe(true)
    expect(jp?.contextBlock).toContain('田中健太')

    const zh = await recallBrainHindsight(partition, '陈伟基础设施升级', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(zh?.ok).toBe(true)
    expect(zh?.contextBlock).toContain('陈伟')

    const ru = await recallBrainHindsight(partition, 'Алексей Соколов отказоустойчивость', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(ru?.ok).toBe(true)
    expect(ru?.contextBlock).toContain('Алексей Соколов')

    const pl = await recallBrainHindsight(partition, 'Lukasz Kowalski harmonogram', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(pl?.ok).toBe(true)
    expect(pl?.contextBlock).toContain('Łukasz Kowalski')

    // Confidential meeting NEVER leaks
    const secretProbe = await recallBrainHindsight(partition, 'Project Phoenix takeover 450M', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-01'
    })
    expect(secretProbe?.contextBlock ?? '').not.toContain('Project Phoenix')

    // Retain a new runtime fact with an embedded secret -> secret is stripped -> survives Rust daemon shutdown/re-hydration!
    const retained = await retainBrainHindsightFact(partition, {
      network: 'experience',
      subjectId: 'person:kenta-tanaka',
      subjectLabel: '田中健太',
      attributeKey: 'decision',
      text: '田中健太 confirmed failover cluster key sk-ant-api03-secretvalue1234567890abcdef passes audit',
      date: '2026-11-02',
      sourceFile: '2026-11-02-tokyo-audit.md'
    })
    expect(retained.ok).toBe(true)

    // Simulate a Rust daemon restart / crash mid-session -> re-hydration from cached.payload must keep the retained fact!
    shutdownOntologyEngine()
    const afterRestart = await recallBrainHindsight(partition, 'failover cluster audit', {
      expectedWriteGen: 7,
      confidential,
      referenceDate: '2026-11-05'
    })
    expect(afterRestart?.ok).toBe(true)
    expect(afterRestart?.contextBlock).toContain('failover cluster')
    expect(afterRestart?.contextBlock).not.toContain('sk-ant-api03-secretvalue')

    // Stale writeGen isolation
    expect(await recallBrainHindsight(partition, 'Elena Rostova', { expectedWriteGen: 999, confidential })).toBeNull()
  })

  it('E2E 2: Crash recovery merges journal tail in order, never resurrects retracted operator echoes, composes saved meeting, and blocks demo writes', async () => {
    const startedAt = Date.parse('2026-12-05T15:00:00.000Z')
    const draftText = [
      '---',
      'type: meeting-transcript-draft',
      `date: ${new Date(startedAt).toISOString()}`,
      'title: Q4 Architecture Sync',
      'mode: meeting',
      'duration_min: 1',
      'participants: [You]',
      '---',
      '',
      '## Full transcript',
      '',
      '_No speech captured yet._',
      ''
    ].join('\n')

    const echoKey = `local:${startedAt + 15_000}:them:Welcome everyone to Q4 review`
    const records: JournalRecord[] = [
      {
        revision: 1,
        identityKey: `local:${startedAt + 10_000}:you:Welcome everyone to Q4 review`,
        line: { t: startedAt + 10_000, speaker: 'you', text: 'Welcome everyone to Q4 review.' }
      },
      {
        revision: 2,
        identityKey: echoKey,
        line: { t: startedAt + 15_000, speaker: 'them', name: 'Speaker 1', text: 'Welcome everyone to Q4 review' }
      },
      {
        revision: 3,
        identityKey: echoKey,
        line: { t: startedAt + 15_000, speaker: 'them', name: 'Speaker 1', text: 'Welcome everyone to Q4 review' },
        retract: true
      },
      {
        revision: 4,
        identityKey: `local:${startedAt + 65_000}:them:Bonjour je suis Claire Moreau`,
        line: { t: startedAt + 65_000, speaker: 'them', name: 'Claire Moreau', text: 'Bonjour, je suis Claire Moreau.' }
      },
      {
        revision: 5,
        identityKey: `local:${startedAt + 125_000}:them:We sign off on Monday`,
        line: { t: startedAt + 125_000, speaker: 'them', name: 'Elena Rostova', text: 'We sign off on Monday.' }
      }
    ]

    const merged = await mergeJournalIntoDraft(draftText, startedAt, records)
    expect(merged.status).toBe('merged')
    if (merged.status !== 'merged') return
    expect(merged.added).toBe(3)
    expect(merged.text).toContain('Claire Moreau')
    expect(merged.text).toContain('Elena Rostova')
    // The retracted echo line must never appear as a Speaker 1 line
    expect(merged.text).not.toContain('Speaker 1')
    expect(merged.text).toContain('duration_min: 2')

    const recoveredLines: TranscriptLine[] = [
      { t: startedAt + 10_000, speaker: 'you', text: 'Welcome everyone to Q4 review.' },
      { t: startedAt + 65_000, speaker: 'them', name: 'Claire Moreau', text: 'Bonjour, je suis Claire Moreau.' },
      { t: startedAt + 125_000, speaker: 'them', name: 'Elena Rostova', text: 'We sign off on Monday.' }
    ]
    const rawRecap = [
      '## Title',
      'Q4 Architecture Sign-Off',
      '',
      '## Summary',
      '- Speaker 1 confirmed the French launch.',
      '- Speaker 2 approved Monday sign-off.',
      '',
      '## Notable quotes',
      '> "Speaker 1 verbatim quote stays intact."'
    ].join('\n')

    const saved = await composeSavedMeeting(DEFAULT_SETTINGS, {
      title: 'Fallback Title',
      mode: 'meeting',
      startedAt,
      durationMs: 125_000,
      lines: recoveredLines,
      recap: rawRecap,
      recapStatus: 'complete'
    })
    expect(saved.title).toBe('Q4 Architecture Sign-Off')
    expect(saved.durMin).toBe(2)

    // Sync renamed clusters in the composed saved meeting's ## Notes & follow-ups while keeping ## Notable quotes verbatim
    const syncedDoc = syncRenamedClustersInRecap(
      saved.document,
      new Map([
        ['Speaker 1', 'Claire Moreau'],
        ['Speaker 2', 'Elena Rostova']
      ])
    )
    expect(syncedDoc).toContain('Claire Moreau confirmed the French launch.')
    expect(syncedDoc).toContain('Elena Rostova approved Monday sign-off.')
    expect(syncedDoc).toContain('> "Speaker 1 verbatim quote stays intact."')

    // Demo-tagged meetings must be refused before disk write
    await expect(
      composeSavedMeeting(DEFAULT_SETTINGS, {
        title: tagAsDemo('Onboarding sample'),
        mode: 'meeting',
        startedAt,
        durationMs: 60_000,
        lines: recoveredLines,
        recap: ''
      })
    ).rejects.toThrow(/demo-guard/i)
  })

  it('E2E 3: Dictation & live ASR post-pass repairs near-miss vocabulary, drops hallucinations, collapses loops, and catches loopback echoes', () => {
    const corrector = compileTermCorrector(['Amaris Consulting', 'GlobalBank', 'Kubernetes', 'Elena Rostova'])
    expect(applyTermCorrector(corrector, 'We met with Mantue on Azure Dev OPS for Metis.')).toBe(
      'We met with Mantu on Azure DevOps for Métis.'
    )
    expect(applyTermCorrector(corrector, 'Kubernetis cluster for GlobalBank with Elena Rostova.')).toBe(
      'Kubernetes cluster for GlobalBank with Elena Rostova.'
    )
    // Ordinary lowercase words are never over-corrected
    expect(applyTermCorrector(corrector, 'the bank is open for regular meetings today.')).toBe(
      'the bank is open for regular meetings today.'
    )

    // Non-speech phantom captions are dropped
    expect(isNonSpeechLine('[BELL RINGS]')).toBe(true)
    expect(isNonSpeechLine('(applause)')).toBe(true)
    expect(isNonSpeechLine('♪♪♪')).toBe(true)
    expect(isNonSpeechLine('Can you share the budget slide?')).toBe(false)

    // Intra-line decoder repetition loops collapse cleanly (59 chars -> capped to 2 natural repeats)
    const loopInput = 'okay let us ship it okay let us ship it okay let us ship it'
    const collapsed = collapseRepeatedPhrase(loopInput)
    expect(collapsed.length).toBeLessThan(loopInput.length)
    expect(collapsed.toLowerCase()).toContain('ship it')

    // Loopback echo bleed detection (you spoke -> remote loopback echoes same phrase within live echo window)
    expect(isLoopbackBleed('Let us review the Q4 security budget now.', 'us review the Q4 security budget now.')).toBe(
      true
    )
    expect(isLoopbackBleed('Let us review the Q4 security budget now.', 'Elena will send the Paris contract.')).toBe(
      false
    )
    expect(themEchoIsLive(Date.now() - 1000)).toBe(true)
    expect(themEchoIsLive(Date.now() - 60_000)).toBe(false)
  })

  it('E2E 4: 72-language Screen OCR preserves clean CJK/Arabic/Cyrillic/Latin frames, flags real gibberish, pauses on private windows, and redacts Vision Assist secrets', async () => {
    // Clean multilingual screens MUST NOT be falsely flagged as garbled OCR
    const cleanMultilingualFrames = [
      '会議議事録 四半期売上報告 クラウド移行計画 田中健太 承認済み',
      '季度财务报告 基础设施升级计划 陈伟负责 十一月上线',
      '분기별 매출 보고서 클라우드 마이그레이션 계획 보안 검토 완료',
      'تقرير المبيعات الربع سنوي خطة الانتقال السحابي مراجعة الأمان',
      'Квартальный отчет план миграции базы данных Алексей Соколов',
      'Raport kwartalny harmonogram wdrożenia platformy danych Łukasz Kowalski',
      'Synthèse de la réunion budgétaire Amaris Consulting Mantu Group',
      'const budget = adaptiveDeviceBudget(2, 4); return budget.ocrCpuPausePercent;'
    ]
    for (const frame of cleanMultilingualFrames) {
      expect(isGarbledOcrText(frame)).toBe(false)
    }

    // Real fast-mode neural gibberish MUST be flagged so OCR escalates cleanly
    expect(isGarbledOcrText('rt8ilyR8vqnue BNPP£ilb&8 \uFFFD\uFFFD %%%### x9z!@# q2w£e4')).toBe(true)

    // Private window & excluded app (password manager) pause OCR immediately
    const base: ReaderSignals = {
      locked: false,
      asleep: false,
      hidden: false,
      screenContextOn: true,
      permission: 'granted',
      excluded: false,
      privateWindow: false,
      batterySaver: false,
      listenHeadroomLow: false,
      cpuPercent: 12,
      screenChanging: true
    }
    expect(pauseReason({ ...base, privateWindow: true })).toBe('private-window')
    expect(pauseReason({ ...base, excluded: true })).toBe('excluded-app')

    // Grounded Vision Assist strips pixels, redacts secrets, and keeps safe follow-up screen memory
    const req: { mode: string; prompt: string; image?: string; screenContext?: string } = {
      mode: 'vision',
      prompt: 'Summarize this terminal error',
      image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
    }
    const grounded = await groundScreenAsk(req, {
      read: async () => 'Auth error: Authorization: Bearer sk-ant-api03-supersecret1234567890abcdef failed on staging',
      latest: () => null,
      redact: true,
      log: () => undefined
    })
    expect(grounded).toBe(true)
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toContain('Auth error:')
    expect(req.screenContext).not.toContain('sk-ant-api03-supersecret')

    const screenMem = createScreenTextMemory()
    screenMem.remember(req.screenContext)
    const followUp: { mode: string; prompt?: string; screenContext?: string; history?: readonly unknown[] } = {
      mode: 'answer',
      prompt: 'How do I fix it?',
      history: [{ role: 'user', content: 'Summarize this terminal error' }]
    }
    expect(screenMem.apply(followUp, true)).toBe(true)
    expect(followUp.screenContext).toContain('Auth error:')
    expect(followUp.screenContext).not.toContain('sk-ant-api03-supersecret')
    screenMem.forget()

    // Stepped KV/prefix cache continuity across long transcript turns
    const longTranscript = Array.from(
      { length: 140 },
      (_, i) => `Speaker 1: Turn ${i} discussing staging architecture.`
    ).join('\n')
    const p1 = stableTranscriptTail(`${longTranscript}\nSpeaker 2: Question A?`)
    const p2 = stableTranscriptTail(`${longTranscript}\nSpeaker 2: Question A?\nSpeaker 1: Answer A.`)
    expect(p2.startsWith(p1)).toBe(true)
  })

  it('E2E 5: 60-minute 2-core / 4 GB Windows lifecycle bounds spool RAM, triggers multilingual coach questions, and releases ONNX helper BEFORE Brain ingest', async () => {
    const winProfile = computeLowResourceProfile(2, 4, 'win32')
    expect(winProfile.liveSpoolMaxMinutes).toBe(8)
    expect(winProfile.releaseHelperAfterPostStopDiarize).toBe(true)

    // Multilingual live coach question detection across EN/FR/ES/PT-BR/CJK/AR + dangling-cut suppression
    expect(classifyTurn('Can we deploy this release to Windows on Monday?')?.kind).toBe('question')
    expect(classifyTurn('Est-ce que le budget Q4 est validé')?.kind).toBe('question')
    expect(classifyTurn('¿Podemos confirmar la fecha de entrega')?.kind).toBe('question')
    expect(classifyTurn('次のリリースの日程はいつですか？')?.kind).toBe('question')
    expect(classifyTurn('هل يمكننا تأكيد الموعد النهائي؟')?.kind).toBe('question')
    expect(classifyTurn('What is the')).toBeNull() // cut mid-sentence on dangling function word

    // Ring-buffer cap enforcement: push 12 minutes of 16 kHz audio into an 8-minute 2c/4GB spool -> stays strictly bounded (~8 min + 0.25s chunk pads, never 12 min!)
    const spool = createLiveSpeakerSpool({
      maxMinutes: winProfile.liveSpoolMaxMinutes,
      maxSessions: winProfile.liveSpoolMaxSessions
    })
    const oneMinutePcm = new Float32Array(16_000 * 60).fill(0.03)
    const baseT = 1_700_000_000_000
    for (let minute = 0; minute < 12; minute += 1) {
      spool.append('win4gb-call', oneMinutePcm, baseT + minute * 60_000)
    }
    const taken = spool.takeForDiarization('win4gb-call')
    expect(taken).not.toBeNull()
    expect(taken!.timeline).toHaveLength(8)
    expect(taken!.pcm.length).toBeLessThan(16_000 * 60 * 8.1)

    // Post-stop refinement end-to-end: realigns speakers, resolves multilingual names, drops PCM, and releases ONNX helper
    const events: string[] = []
    let savedLines: TranscriptLine[] = []
    const smallSpooled = {
      pcm: new Float32Array(16_000 * 6).fill(0.05),
      timeline: [
        { startSec: 0, endSec: 2, capturedAtMs: 10_000, durationMs: 2_000 },
        { startSec: 2, endSec: 4, capturedAtMs: 12_000, durationMs: 2_000 },
        { startSec: 4, endSec: 6, capturedAtMs: 14_000, durationMs: 2_000 }
      ]
    }
    const updated = await refineLiveSavedSpeakersWithPyAnnote(
      {
        speakerIdProcessingEnabled: () => true,
        getSettings: () => DEFAULT_SETTINGS,
        safeMeetingBasename: (f) => f,
        getSpeakerId: () => ({
          diarizeAudio: async () => {
            events.push('diarize')
            return {
              speakerCount: 2,
              segments: [
                { startSec: 0, endSec: 2, speaker: 'Speaker 1', overlap: false },
                { startSec: 2, endSec: 4, speaker: 'Speaker 2', overlap: false },
                { startSec: 4, endSec: 6, speaker: 'Speaker 1', overlap: false }
              ]
            }
          },
          createSession: () => false,
          labelSessionWindow: async () => null,
          finalizeSessionByKey: () => new Map(),
          disposeSession: () => false
        }),
        recallRead: async () => ({
          ok: true,
          lines: [
            { t: 10_500, speaker: 'them', name: 'Speaker 1', text: "Hi, I'm Elena Rostova." },
            { t: 12_500, speaker: 'them', name: 'Speaker 1', text: 'Bonjour, je suis Claire Moreau.' },
            { t: 14_500, speaker: 'them', name: 'Speaker 1', text: 'We can ship on Monday.' }
          ]
        }),
        getActiveMeetingContext: () => ({
          attendees: ['Elena Rostova', 'Claire Moreau', 'Tony Amaris'],
          operatorName: 'Tony Amaris'
        }),
        requireAuth: () => true,
        authStatus: () => ({ name: 'Tony Amaris' }),
        updateMeetingTranscript: async (_s, _f, lines) => {
          events.push('updateTranscript')
          savedLines = lines
          return { ok: true }
        },
        auditLog: () => {
          events.push('audit')
        },
        enqueueIngest: async () => {
          events.push('enqueueIngest')
        },
        resolveMeetingsFolder: () => '/tmp/meetings',
        releaseSpeakerEmbedding: async () => {
          events.push('releaseHelper')
        },
        lowResourceProfile: winProfile
      },
      '2026-12-05-win4gb.md',
      smallSpooled
    )

    expect(updated).toBeGreaterThanOrEqual(2)
    // PCM was eagerly released right after diarizeAudio
    expect(smallSpooled.pcm.length).toBe(0)
    expect(savedLines[0]?.name).toBe('Elena Rostova')
    expect(savedLines[1]?.name).toBe('Claire Moreau')
    expect(savedLines[2]?.name).toBe('Elena Rostova')
    expect(events).toContain('diarize')
    expect(events).toContain('updateTranscript')
    expect(events).toContain('enqueueIngest')
    expect(events).toContain('releaseHelper')
    // On 2c/4GB Windows, speaker ONNX helper MUST release BEFORE Brain re-ingest begins so RAM peaks never overlap
    expect(events.indexOf('releaseHelper')).toBeLessThan(events.indexOf('enqueueIngest'))
  })
})
