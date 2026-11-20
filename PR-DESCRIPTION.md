Ticket: Backlog row METIS-MAIN-COLOR-PARITY-7F00DA

## Plan

The parity test paints the pre-split stylesheet and the current one and requires `--color-accent` to compute to `#7f00da`. `git log --diff-filter=A` for `src/renderer/src/tokens.css` stops at the layout commit `a4034377`, whose parent blob `src/renderer/src/styles.css` is already the `@import` shell. Inline that shell's relative imports from the same revision, the way `readAppCss()` inlines the working tree, then keep the `#7f00da` assertion and the screenshot compare.

## Root cause

Test history lookup, not the product colour. `scripts/check-color-literals.test.ts` (main, lines 216-221) does `git show <tokens-add>^:src/renderer/src/styles.css` and then `flatten()` deletes every `@import`. That object is the import shell: it `@import`s `./tokens.css` and does not declare `--color-accent`. The declaration is in the sibling blob `a4034377^:src/renderer/src/tokens.css:10` (`--color-accent: #7f00da`). The page therefore reads an empty accent. Current product `resources/metis/src/renderer/src/tokens.css:10` is the same `#7f00da`. On main the failure is `expected '' to be '#7f00da'` at `scripts/check-color-literals.test.ts:262`.

## Test

No new red commit: the test was already red on `514c24b9709f603daed313ab0f88ca4288e068b9`. After the lookup fix, `npx vitest run scripts/check-color-literals.test.ts` passed 10/10 three times. `npm run typecheck` passed. Biome 2.3.10 `check` on the changed file reported no fixes. Full `npx vitest run` from `resources/metis`: 1697 files passed, 2 failed, 5 skipped; 22299 tests passed, 1 failed, 62 skipped. The two file failures are `ForgetPerson.test.tsx` and `right-edge.layout.test.ts`, left untouched.

## Rollback

`git revert 5a38b6b724b538360be1e029d25d38312c1cf801 5423aa4c72a9ad53a51175612dd5497f5f97e144`

Verified-by: pending
