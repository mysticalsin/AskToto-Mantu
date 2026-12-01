# Speech-pack boot order mutants

Each mutant edits `resources/metis/src/main/index.ts` and is checked by `speechPackRegistersBeforeFirstWindow`. The positive test expects that function to return true. A kill is that test failing.

Command (exit 1, 13 failed):

```
cd resources/metis && npx vitest run src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts --reporter=verbose
```

Log: `/tmp/loop9-mutants.log` at the time of this run. The same text is in the loop 9 export log.

## M1

Change: delete the synchronous `startSpeechPackForBoot()` call.

Test: `M1 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M1 still registers speech before the first window 59ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M1 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M4

Change: put an uncalled `void (() => { startSpeechPackForBoot() })` before the window, and move the real `startSpeechPackForBoot()` to after `withBootFirstShowDeferred(createWindow)`.

Test: `M4 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M4 still registers speech before the first window 42ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M4 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M5

Change: define `function bootSpeechPack() { startSpeechPackForBoot() }` before the window, and call `bootSpeechPack()` after `withBootFirstShowDeferred(createWindow)`.

Test: `M5 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M5 still registers speech before the first window 41ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M5 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M6

Change: replace the boot call with `if (false) startSpeechPackForBoot()`.

Test: `M6 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M6 still registers speech before the first window 38ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M6 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M7

Change: delete the early call and insert `startSpeechPackForBoot()` after the first `withBootFirstShowDeferred(createWindow)`.

Test: `M7 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M7 still registers speech before the first window 39ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M7 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M8

Change: replace the boot call with the comment `/* startSpeechPackForBoot() */`.

Test: `M8 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M8 still registers speech before the first window 41ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M8 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M9

Change: delete the early call and insert `startSpeechPackForBoot()` after `withBootFirstShowDeferred(() => runStep('createWindow', createWindow))`.

Test: `M9 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M9 still registers speech before the first window 37ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M9 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M10

Change: put an uncalled `void (() => { startSpeechPackForBoot() })` and `const startSpeechAlias = startSpeechPackForBoot` before the window, then call `startSpeechAlias()` after `withBootFirstShowDeferred(createWindow)`.

Test: `M10 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M10 still registers speech before the first window 39ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M10 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M11

Change: replace the boot call with `let speechBootDecoy: ReturnType<typeof startSpeechPackDesktopFromMain> | null = null`.

Test: `M11 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M11 still registers speech before the first window 41ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M11 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## M12

Change: replace the boot call with `if (0) startSpeechPackForBoot()`.

Test: `M12 still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M12 still registers speech before the first window 36ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > M12 still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## microtask

Change: replace the boot call with `queueMicrotask(() => startSpeechPackForBoot())`.

Test: `microtask still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > microtask still registers speech before the first window 40ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > microtask still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## timeout

Change: replace the boot call with `setTimeout(() => startSpeechPackForBoot(), 0)`.

Test: `timeout still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > timeout still registers speech before the first window 43ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > timeout still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```

## decoy-computed

Change: put an uncalled `void (() => { startSpeechPackForBoot() })` and `const speechFns = { go: startSpeechPackForBoot }` before the window, then call `speechFns.go()` after `withBootFirstShowDeferred(createWindow)`.

Test: `decoy-computed still registers speech before the first window`

```
× src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > decoy-computed still registers speech before the first window 42ms
  → expected false to be true // Object.is equality
FAIL  src/main/speech-pack-boot-order.mutant-kill.evidence.test.ts > mutant kill evidence > decoy-computed still registers speech before the first window
AssertionError: expected false to be true // Object.is equality
```
