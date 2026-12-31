# Managed policy keys

Every key the app reads from `managed-config.json`. How the file works, where it goes and what wins: [ADMIN-GUIDE.md](ADMIN-GUIDE.md).
A test (`src/main/policy-keys-doc.test.ts`) fails when this list and the code differ.

## Policy rules

| Key | Default | Effect | Read from |
|---|---|---|---|
| `locked` | none | Names of settings the user cannot change. | both |
| `lockedKeys` | none | Older name for `locked`. | both |
| `allowedProviders` | all | Only these AI providers. `[]` allows none. | both |
| `egressAllowlist` | all | Only these hosts, plus this PC. See [NETWORK-EGRESS.md](NETWORK-EGRESS.md). | both |
| `requireAuth` | off | `true` blocks the app until the user signs in. | both |
| `localSpeechPack` | app default | `blocked` stops the on-device speech download. | both |
| `customMcp` | none approved; people may add their own | Which tool servers are allowed. With it, only the servers it lists run, a person's own included. `{"allow": false}` allows none. Polo, Odoo, HubSpot, Spotlight Ref and Pipedream are not part of it: see `egressAllowlist`. A per-user file can only narrow it. See the [runbook](runbooks/custom-mcp-m365-admin.md). | both |
| `azure` | built into the installer | `clientId`, `tenantId`, `allowedDomain` for sign-in. | machine |
| `allowNoSso` | off | `true` lets the app run with no sign-in configured. | machine |
| `allowDebugSwitches` | off | `true` lets debugging command line switches start. Test PCs only. | machine |
| `disableAutoUpdate` | off | `true` stops the app updating itself. | machine |
| `updateFeedUrl` | public release feed | https folder that serves your own updates. | machine |
| `escrowPubKey` | none | Public key that can also open new encrypted meetings. | machine |
| `operatorReporting` | on | `false` stops usage reporting. | machine |

## Settings

Any setting below can be given a default in the file, and locked with `locked`. A wrong type is ignored for that key.

### AI providers and answers

| Key | Default | Effect |
|---|---|---|
| `provider` | `"anthropic"` | Provider that answers. A profile that never chose gets the first ready one. |
| `providerPriority` | `"api"` | `cli` uses a connected command line tool before an API key. |
| `providerFallbackOrder` | `[]` | Order to try other providers in when one fails. |
| `providerModels` | `{"dust":"vJxYHvTRBT"}` | Model (or agent id) per provider, base level. |
| `providerModelsThinking` | `{}` | Model per provider, thinking level. |
| `providerModelsDeep` | `{}` | Model per provider, deep level. |
| `providerModelsSpotlightRef` | `{"dust":"GOr913Zr5V"}` | Agent used to look up sales references. |
| `customBaseUrl` | `""` | Address of an OpenAI-compatible endpoint. https only. |
| `thinkingMode` | `"auto"` | `auto` picks the level per question, `always` the strongest, `never` the lightest. |
| `routingMode` | `"api"` | Always the API. Other stored values are read as `api`. |
| `resilience` | both on | `budgetPreempt`: leave a provider that is about to hit its limit. `preferFreeOnExhaustion` is still read and changes nothing. |
| `temperature` | `0.4` | Answer randomness, 0 to 1. |
| `askFollowUpMemory` | `true` | Follow-up questions remember earlier ones. |
| `askSaveConversations` | `false` | Keep chats and typed text across restarts. |
| `askCaveman` | `"full"` | How short typed answers are. |
| `codingLevel` | `"intermediate"` | Level of code explanations. |
| `keepAnswersOpen` | `false` | Answers stay open instead of closing by themselves. |
| `generalAnswerCache` | `true` | Reuse saved answers to general questions on this PC. |
| `instantSuggestions` | `true` | Prepare the next suggestion ahead. Uses more provider credits. |
| `autoSuggest` | `true` | Suggest during a meeting. |
| `suggestEverySec` | `8` | Seconds between suggestions, 5 to 120. |
| `cliConnected` | `{}` | Internal state the app writes. Do not set. |
| `lastClickedCli` | `null` | Internal state the app writes. Do not set. |
| `cliNoticeAck` | `false` | Internal state the app writes. Do not set. |
| `localLlm` | off | Local AI was removed. Every switch reads as off. |

### Dust, sign-in and connections

| Key | Default | Effect |
|---|---|---|
| `dustWorkspaceId` | `""` | Dust workspace id. |
| `dustBaseUrl` | `"https://dust.tt"` | Dust region address. https only. |
| `dustSessionOrigin` | `"oauth"` | Internal state the app writes. Do not set. |
| `dustTokenMintedAt` | `0` | Internal state the app writes. Do not set. |
| `azureClientId` | `""` | Sign-in app id. Prefer the `azure` policy key. |
| `azureTenantId` | `""` | Sign-in tenant id. Prefer the `azure` policy key. |
| `azureAllowedDomain` | `""` | Email domains allowed to sign in. Prefer the `azure` policy key. |
| `microsoftAuth` | `"signedOut"` | Internal state the app writes. Do not set. |
| `mcpConnections` | `[]` | Task and CRM connections the user added. Keys are stored apart. |

### Screen and privacy

| Key | Default | Effect |
|---|---|---|
| `contentProtection` | `false` | Hide the window from screen capture and sharing. |
| `privateView` | `false` | The app never looks at the screen. |
| `screenAsk` | `true` | Screen buttons and shortcuts may capture the screen. |
| `screenHoverPrewarm` | `false` | Take a frame on hover, before the click. |
| `backgroundScreenContext` | `true` | Read the screen on this PC ahead of a question. |
| `redactSensitive` | `true` | Remove card numbers and keys from text sent to a cloud model. |
| `sendAskText` | `false` | Send typed questions with usage reporting. |
| `permissionState` | empty | Internal state the app writes. Do not set. |

### Meetings and storage

| Key | Default | Effect |
|---|---|---|
| `meetingsFolder` | `""` | Where meetings are saved. Empty means the default folder. |
| `teamTranscriptFolders` | `[]` | Shared folders also read into the second brain. |
| `autoSaveTranscripts` | `true` | Save each meeting. |
| `encryptTranscripts` | `true` | Encrypt saved transcripts and notes. |
| `transcriptRetentionDays` | `0` | Delete meetings older than this many days. 0 keeps all. |
| `brainRetention` | `{}` | Retention rules for second brain records. |
| `liveMeetingJournal` | `true` | Keep a journal so a meeting survives a crash. Off writes none. |
| `keepMeetingAudioForCarefulPass` | `true` | Keep audio until the careful second transcription is done. |
| `recordingConsent` | `false` | The user accepted the recording notice. |
| `requireConsentIndicator` | `true` | Show the reminder to tell people they are recorded, every time Listen starts. A person can turn it off; lock it to keep it on. |
| `lastConsentReminderAt` | `0` | Internal state the app writes. Do not set. |
| `meetingNotifications` | `false` | Notify one minute before a meeting. |
| `meetingAutoRecord` | `false` | Start listening by itself for calendar meetings. |
| `teamsChatNotice` | `true` | Prepare a recording notice for the meeting chat. |
| `teamsChatNoticeSetByUser` | `false` | Internal state the app writes. Do not set. |
| `teamsPresenceJoin` | `true` | Offer to start when presence shows a call. |
| `teamsPresenceUrl` | `""` | Presence service address. |
| `teamsPresenceScope` | `""` | Presence service sign-in scope. |
| `publishBrainPages` | `false` | Write readable pages under the meetings folder. Unset, it follows the opposite of `encryptTranscripts`. |
| `graphifyEnabled` | `true` | Build a knowledge graph of the meetings folder. |
| `graphifyAutoRebuild` | `true` | Rebuild that graph after changes. |
| `graphifyBackend` | `"auto"` | Which model builds the graph. |
| `brainConsolidation` | off | Batch second brain extraction into one or two passes a day. |
| `timeSaved` | 0.2, 5 to 30 min | Assumptions for the time saved figure. |
| `usageStats` | zero | Internal state the app writes. Do not set. |

### Speech and audio

| Key | Default | Effect |
|---|---|---|
| `asrEngine` | `"parakeet"` | On-device speech engine: `parakeet`, `whisper`, `cohere`, `tinyasr` or `apple` (macOS). On a new profile the app picks one by memory, processor and language ([which one](design/SPEECH-MODEL-CHOICE.md)); a managed value wins. |
| `asrQuality` | `"best"` | `best` or `fast`. |
| `asrLanguage` | `"auto"` | Spoken language, or `auto`. |
| `asrCorrections` | `[]` | Words to always correct. |
| `asrEntityBias` | `true` | Spell known names as the second brain has them. |
| `cloudSttProvider` | `"unconfigured"` | Cloud speech provider. `unconfigured` means the default route. |
| `brokerSpeech` | not configured | Cloud speech relay settings. |
| `cfAiGatewayId` | `""` | Gateway id for direct cloud speech. |
| `cloudflareAccountId` | `""` | Account id for direct cloud speech. |
| `enterpriseLive` | off | Managed profile: `managed`, `inferenceMode` (`cloud-only` forbids on-device speech), `summaryOnly` (no full transcript saved). |
| `audioSource` | `"both"` | `mic`, `system` or `both`. |
| `micDeviceId` | `""` | Preferred microphone. |
| `micDeviceLabel` | `""` | Its name. |
| `speakerId` | `{"enabled":true,"saveVoiceprints":false}` | Speaker labels. `saveVoiceprints` keeps voice profiles between meetings. |
| `liveTranslationTarget` | `"off"` | Translate live text into this language. |
| `meetingSpeechWorker` | `true` | Run speech coding in a separate thread. Off only for troubleshooting. |
| `asrLastFallbackAt` | `null` | Internal state the app writes. Do not set. |
| `asrWebgpuFallbackAt` | `null` | Internal state the app writes. Do not set. |
| `asrImportTierFallbackAt` | not set | Internal state the app writes. Do not set. |
| `micOnlyFallbackAt` | `null` | Internal state the app writes. Do not set. |
| `speechLastCloudFallbackAt` | `null` | Internal state the app writes. Do not set. |

### Coach and meeting preparation

| Key | Default | Effect |
|---|---|---|
| `liveCoach` | `false` | Live coach. |
| `liveCoachIntensity` | `"standard"` | How often the coach speaks. |
| `liveCoachSources` | `{}` | Which connections the coach may read. |
| `companyIntelSources` | `{}` | Which public company sources are read. All start off. |
| `companyIntelFeeds` | `[]` | Extra https news feeds. |
| `companyIntelContact` | `""` | Contact address some public sources require. Read from the machine policy only. |
| `monidPrepEnabled` | `false` | Outside service for attendee preparation. Sends attendee identity. |
| `monidAutoSecondBrain` | `false` | Save its results into the second brain. |
| `monidVaultSyncFolder` | `""` | Folder for its exported notes. |

### Modes, profile and language

| Key | Default | Effect |
|---|---|---|
| `mode` | `"general"` | Mode in use. |
| `customModes` | `[]` | Modes the user created. |
| `modePrompts` | `{}` | Instruction text per mode. |
| `contextDocs` | `{}` | Reference files per mode. |
| `systemPrompt` | built-in text | Base instruction sent to the model. |
| `profile` | empty | Name, role and notes used in answers. |
| `outputLanguage` | `"auto"` | Answer language, or `auto`. |
| `summaryLanguage` | `"auto"` | Summary language, or `auto`. |
| `voiceActions` | not chosen | Voice commands and dictation keys. |
| `quietMode` | `"calls-and-screen-sharing"` | When the app holds back pop-ups. |
| `interruptionMode` | `"questions"` | What may interrupt during a meeting. |

### Window and sounds

| Key | Default | Effect |
|---|---|---|
| `keepOnTop` | `false` | Windows: stay above other windows. |
| `launchAtLogin` | `false` | Start when the user signs in. |
| `shortcuts` | `{}` | Keyboard shortcuts. An empty value unbinds. |
| `showLiveTranscript` | `false` | Show the live text panel. |
| `showFullTranscriptInReview` | `false` | Open the full transcript in review. |
| `playListenChime` | `true` | Sound when listening starts. |
| `soundCues` | `true` | Answer and error sounds. |
| `uiSounds` | `true` | Button sounds. |
| `quickActionsRainbow` | `true` | Coloured border on quick actions. |
| `overlayOpacity` | `1` | Window transparency, 0.3 to 1.5. |
| `autoHideOverlay` | `true` | Hide the bar until the pointer reaches it. |
| `overlayLayout` | `"hide"` | `hide`, `island` or `bar`. |
| `overlayOrbStyle` | `"jakub"` | Look of the resting bar. |
| `stealthTheme` | `"aurora"` | Glow while hidden from sharing. |
| `overlayPlacement` | `"top-center"` | `top-center` or `right-edge`. |
| `showOnDisplay` | `null` | Which screen shows the app. |
| `overlayRightEdgeYByDisplay` | `{}` | Internal state the app writes. Do not set. |
| `overlayRightEdgeAnchorByDisplay` | `{}` | Saved position on the right edge. |
| `onboardingDone` | `false` | Skip the first-start guide. |
| `onboardingDoneAt` | `0` | Internal state the app writes. Do not set. |
| `companyAiRemovedNotice` | not set | Internal state the app writes. Do not set. |

### Licence and operator (internal)

| Key | Default | Effect |
|---|---|---|
| `licenseServerUrl` | `""` | Internal state the app writes. Do not set. |
| `licenseKey` | `""` | Internal state the app writes. Do not set. |
| `licenseCompanyName` | `""` | Internal state the app writes. Do not set. |
| `licenseSeatCap` | `0` | Internal state the app writes. Do not set. |
| `licenseExpiresAt` | `null` | Internal state the app writes. Do not set. |
| `licenseValid` | `false` | Internal state the app writes. Do not set. |
| `licenseLastValidatedAt` | `0` | Internal state the app writes. Do not set. |
| `licenseGateEnabled` | `false` | Internal state the app writes. Do not set. |
| `licenseLease` | `""` | Internal state the app writes. Do not set. |
| `trialStartedAt` | `null` | Internal state the app writes. Do not set. |
| `operatorLicenseToken` | `""` | Internal state the app writes. Do not set. |
| `operatorLicenseJti` | `""` | Internal state the app writes. Do not set. |
| `operatorLicenseLast4` | `""` | Internal state the app writes. Do not set. |
| `operatorLicenseExpiresAt` | `null` | Internal state the app writes. Do not set. |
| `operatorTier` | `null` | Internal state the app writes. Do not set. |
| `operatorEntitlements` | `null` | Internal state the app writes. Do not set. |
| `operatorIntegrationsVersion` | `0` | Internal state the app writes. Do not set. |
| `operatorEntitlementsAt` | `0` | Internal state the app writes. Do not set. |
| `operatorReportingToken` | `""` | Internal state the app writes. Do not set. |
| `operatorReportingJti` | `""` | Internal state the app writes. Do not set. |
| `operatorReportingLast4` | `""` | Internal state the app writes. Do not set. |
| `operatorReportingExpiresAt` | `null` | Internal state the app writes. Do not set. |
| `operatorLicenseOrigin` | `null` | Internal state the app writes. Do not set. |
| `operatorEnrollState` | `"unenrolled"` | Internal state the app writes. Do not set. |
| `operatorEnrollCheckedAt` | `0` | Internal state the app writes. Do not set. |
| `operatorIngestSecret` | `""` | Internal state the app writes. Do not set. |
| `operatorUrl` | `""` | Address of the usage reporting and speech relay service. Empty sends nothing there. |
