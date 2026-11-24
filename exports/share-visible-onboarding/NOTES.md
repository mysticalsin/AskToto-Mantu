# Share-visible onboarding overlay pack

Local apply of tip `b07c3d2c05a19f0701988a73ac8d77b92788c6be`. Do not merge.

| | |
|---|---|
| Tip | `b07c3d2c05a19f0701988a73ac8d77b92788c6be` |
| Base | `9341a771dfd51573d053e09a41d72dd49e49b3d6` (`main` when the branch was cut) |
| Tree after apply | `88bfca5c6a9d3fbe9055f5c8e1ff55d65d6fc5cf` (same tree as the tip) |
| Pull request | https://dev.azure.com/Mantu/VibeApps/_git/Metis/pullrequest/61464 (draft; not required to apply) |

The tip makes hide-from-share opt-in. `contentProtection` defaults off, so onboarding and the bar stay in a screen share. Pressing the eye next to the rainbow turns capture exclusion and the hide rainbow on. A saved `true`, or an org-locked key, stays hidden.

## Apply from the Metis git root

```bash
git am exports/share-visible-onboarding/patches/*.patch
```

That applies the two commits (failing tests, then the fix) and reproduces the tip tree. Skip this if that tip is already in the checkout.

One diff, same paths, no commit messages:

```bash
git apply --check exports/share-visible-onboarding/share-visible-onboarding.patch
git apply exports/share-visible-onboarding/share-visible-onboarding.patch
```

## Apply from `resources/metis`

Paths in this file are relative to the app directory:

```bash
git apply --check ../exports/share-visible-onboarding/share-visible-onboarding.metis-root.patch
git apply ../exports/share-visible-onboarding/share-visible-onboarding.metis-root.patch
```

## Files at the tip

- `resources/metis/docs/design/SCREEN-SHARE-VISIBILITY.md`
- `resources/metis/src/main/index.ts`
- `resources/metis/src/main/store.test.ts`
- `resources/metis/src/renderer/src/App.tsx`
- `resources/metis/src/renderer/src/components/Bar.test.tsx`
- `resources/metis/src/renderer/src/components/Bar.tsx`
- `resources/metis/src/renderer/src/components/ControlBar.tsx`
- `resources/metis/src/renderer/src/stealth-glow.mqa272.test.ts`
- `resources/metis/src/shared/ipc.ts`
- `resources/metis/src/shared/screen-share-default.test.ts`
- `resources/metis/src/shared/screen-share-visibility.ts`
- `resources/metis/src/shared/window-layering.ts`

Checked: `git am` of `patches/` onto `9341a771` produced tree `88bfca5c6a9d3fbe9055f5c8e1ff55d65d6fc5cf`, identical to `b07c3d2c^{tree}`. Both combined diffs reverse-apply cleanly onto that tip.
