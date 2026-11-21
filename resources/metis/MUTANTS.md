# Loop 12

No new mutant. The loop 10 role-marker kill still applies: `strips line breaks and role markers before escaping` passed again after the account file became async. The close-corner test still passes, and the measured confirm box is 16,16 in light and dark.

# Loop 10 mutant kills

## Role markers in profile text

Mutation: `ROLE_MARKER` was replaced with `/$^/` in `graph-profile.ts`, then the file was restored.

```
npx vitest run src/main/graph-profile.test.ts -t "strips line breaks"
```

Killed: `FAIL ... strips line breaks and role markers before escaping`

## Close corner

Before the fix, the layout test timed out because the page did not resolve, and after the page loaded the confirm control was not in the corner. After `fixed left-4 top-4`, the same test passes with the box at 16,16.

```
npx vitest run src/renderer/src/lib/onboarding-close-layout.test.ts
```

# Loop 9 mutant kills

Each claim had one mutation applied on the working tree, the guarding test was run, and the mutation was restored. Commands ran from `resources/metis`.

## Graph title reaches the confirm field

Mutation: `if (!titleEdited) setJobTitle(title)` became `if (false) setJobTitle(title)` in `OnboardingProfileConfirm.tsx`.

```
npx vitest run src/renderer/src/lib/onboarding-t825u.test.ts
```

Killed: `FAIL ... fills the job title when it arrives after the first paint`

## Erasure clears the whole profile

Mutation: `clearSettingsProfile` wrote only `name` and `role`.

```
npx vitest run src/main/features/data-rights/settings-profile-host.eraser.test.ts
```

Killed: `FAIL ... clears company, resume, job description, notes, the session name, and name and role`

## Skip off hides Close

Mutation: the welcome close rendered without the `ALLOW_TEMP_SSO_SKIP` gate.

```
npx vitest run src/renderer/src/lib/onboarding-confirm-step.test.ts
```

Killed: `FAIL ... close keeps the draft and does not mark onboarding done`

## Raw title, no double escape

Mutation: `role = read.jobTitle` became `role = escapeProfileText(read.jobTitle)`.

```
npx vitest run src/main/graph-profile.test.ts
```

Killed: `FAIL ... fills the title from a successful profile read and escapes HTML`

## Prompt escapes the title once

Mutation: `Target role: ${escapePromptText(p.role)}` became `Target role: ${p.role}`.

```
npx vitest run src/main/personas.profile-escape.test.ts
```

Killed: `FAIL ... escapes the stored job title once when building the prompt`

## A different account does not keep the old title

Mutation: `const switched = Boolean(...)` became `const switched = false`.

```
npx vitest run src/main/graph-profile.test.ts
```

Killed: `FAIL ... replaces the title when a different account signs in, and an error clears the old one`

## Command mic checks recording consent

Mutation: the `recordingConsent !== true` return was removed.

```
npx vitest run src/main/voice/voice-actions-runtime.test.ts
```

Killed: `FAIL ... refuses the command mic when recording consent is not granted`

## Close stays hidden when allowSkip is omitted

Mutation: `allowSkip === true` became `allowSkip !== false`.

```
npx vitest run src/renderer/src/components/microsoft-auth-skip.test.tsx
```

Killed: `FAIL ... hides Skip when the organization lock is on`
