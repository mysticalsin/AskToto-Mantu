import { contextBridge, type IpcRenderer } from 'electron'
import { createAiClisPreloadApi } from './ai-clis'
import { createCaptureRightsPreloadApi } from './capture-rights'
import { createCloudSpeechPreloadApi } from './cloud-speech'
import { createCommandConfirmPreloadApi } from './command-confirm'
import { createTranscriptRevisionPreloadApi } from './transcript-revision'
import { createMetricsPreloadApi } from './metrics'
import { createDictationMemoryPreloadApi } from './dictation-memory'
import { createDictationLibraryPreloadApi } from './dictation-library'
import { createVoiceActionsPreloadApi } from './voice-actions'
import { createSessionContextPreloadApi } from './session-context'
import { createTaskCardsPreloadApi } from './task-cards'
import { createContextGrantsPreloadApi } from './context-grants'
import { createScreenMarksPreloadApi } from './screen-marks'
import { createTaskBrowserPreloadApi } from './task-browser'
import { createExportPreloadApi } from './export-reveal'
import { createWalkthroughPreloadApi } from './walkthrough'
import { createSpokenRepliesPreloadApi } from './spoken-replies'
import { createArtifactsPreloadApi } from './artifacts'
import { createLinksPreloadApi } from './links'
import { createAssistantsPreloadApi } from './assistants'
import { createOnboardingInterviewPreloadApi } from './onboarding-interview'
import { createConversationsPreloadApi } from './conversations'
import { createConversationWorkspacePreloadApi } from './conversation-workspace'
import { createUserMemoryPreloadApi } from './user-memory'
import { createMeetingRecordPreloadApi } from './meeting-record'
import { createMeetingMarksPreloadApi } from './meeting-marks'
import { createMeetingAudioPreloadApi } from './meeting-audio'
import { createConnectorAccountsPreloadApi } from './connector-accounts'
import { createAccountChoicePreloadApi } from './connector-account-choice'
import { createAppleCalendarPreloadApi } from './apple-calendar'
import { createQuietPreloadApi } from './quiet'
import { createDictationStatusPreloadApi } from './dictation-status'
import { createComponentOffloadPreloadApi } from './component-offload'
import { createEntitlementPlanPreloadApi } from './entitlement-plan'
import { createAttachmentsPreloadApi } from './attachments'
import { createSuggestionsPreloadApi } from './suggestions'
import { createLiveTranslationPreloadApi } from './live-translation'
import { createRoutinesPreloadApi } from './routines'
import { createUpdateLifecyclePreloadApi } from './update-lifecycle'
import { createDataRightsPreloadApi } from './data-rights'
import { createRecallDeleteAllPreloadApi } from './recall-delete-all'
import { createConversationPreloadApi } from './conversation'
import { createHomeOpenPreloadApi } from './home-open'
import { createCustomMcpPreloadApi } from './custom-mcp'
import { createM365PreloadApi } from './m365'
import { createSpeechRoutePreloadApi } from './speech-route'
import { createMeetingParticipantPreloadApi } from './meeting-participant'
import { createCallTypePreloadApi } from './call-type'
import { createBrainGovernancePreloadApi } from './brain-governance'
import { createBrainStructurePreloadApi } from './brain-structure'
import { createDealDecisionPreloadApi } from './deal-decision'
import { createLiveCoachPreloadApi, exposeLiveCoachQa } from './live-coach'
import { createSignInCancelPreloadApi } from './sign-in-cancel'
import { createCoachEdgePreloadApi } from './coach-edge'
import { createDisplayTargetPreloadApi } from './display-target'
import { createOverlayVisibilityPreloadApi } from './overlay-visibility'

declare const __METIS_QA_IDENTITY__: boolean

/** The preload bridges that are one self-contained feature each, composed here so index.ts stays under its size cap. */
export function createFeaturePreloadApis(ipc: IpcRenderer) {
  // Release preloads drop this branch, so window.totoQa is not exposed. QA-identity builds keep it.
  if (__METIS_QA_IDENTITY__) {
    const page = globalThis as typeof globalThis & { postMessage(message: unknown, origin: string): void }
    void exposeLiveCoachQa(
      ipc,
      (api) => contextBridge.exposeInMainWorld('totoQa', api),
      (event) => page.postMessage(event, '*')
    )
  }
  return {
    ...createCloudSpeechPreloadApi(ipc),
    ...createTranscriptRevisionPreloadApi(ipc),
    ...createMetricsPreloadApi(ipc),
    ...createVoiceActionsPreloadApi(ipc),
    ...createDictationMemoryPreloadApi(ipc),
    ...createDictationLibraryPreloadApi(ipc),
    ...createSessionContextPreloadApi(ipc),
    ...createCommandConfirmPreloadApi(ipc),
    ...createTaskCardsPreloadApi(ipc),
    ...createContextGrantsPreloadApi(ipc),
    ...createScreenMarksPreloadApi(ipc),
    ...createTaskBrowserPreloadApi(ipc),
    ...createExportPreloadApi(ipc),
    ...createWalkthroughPreloadApi(ipc),
    ...createSpokenRepliesPreloadApi(ipc),
    ...createArtifactsPreloadApi(ipc),
    ...createLinksPreloadApi(ipc),
    ...createAssistantsPreloadApi(ipc),
    ...createOnboardingInterviewPreloadApi(ipc),
    ...createConversationsPreloadApi(ipc),
    ...createConversationWorkspacePreloadApi(ipc),
    ...createUserMemoryPreloadApi(ipc),
    ...createMeetingRecordPreloadApi(ipc),
    ...createMeetingAudioPreloadApi(ipc),
    ...createConnectorAccountsPreloadApi(ipc),
    ...createAccountChoicePreloadApi(ipc),
    ...createAppleCalendarPreloadApi(ipc),
    ...createQuietPreloadApi(ipc),
    ...createDictationStatusPreloadApi(ipc),
    ...createAttachmentsPreloadApi(ipc),
    ...createComponentOffloadPreloadApi(ipc),
    ...createEntitlementPlanPreloadApi(ipc),
    ...createSuggestionsPreloadApi(ipc),
    ...createLiveTranslationPreloadApi(ipc),
    ...createRoutinesPreloadApi(ipc),
    ...createUpdateLifecyclePreloadApi(ipc),
    ...createDataRightsPreloadApi(ipc),
    ...createRecallDeleteAllPreloadApi(ipc),
    ...createHomeOpenPreloadApi(ipc),
    ...createConversationPreloadApi(
      ipc,
      (globalThis as typeof globalThis & { document?: Parameters<typeof createConversationPreloadApi>[1] }).document
    ),
    ...createCustomMcpPreloadApi(ipc),
    ...createM365PreloadApi(ipc),
    ...createSpeechRoutePreloadApi(ipc),
    ...createMeetingMarksPreloadApi(ipc),
    ...createMeetingParticipantPreloadApi(ipc),
    ...createCallTypePreloadApi(ipc),
    ...createBrainGovernancePreloadApi(ipc),
    ...createBrainStructurePreloadApi(ipc),
    ...createDealDecisionPreloadApi(ipc),
    ...createLiveCoachPreloadApi(ipc),
    ...createCoachEdgePreloadApi(ipc),
    ...createDisplayTargetPreloadApi(ipc),
    ...createOverlayVisibilityPreloadApi(ipc),
    ...createSignInCancelPreloadApi(ipc),
    ...createCaptureRightsPreloadApi(ipc),
    ...createAiClisPreloadApi(ipc)
  }
}
