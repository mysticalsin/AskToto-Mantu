# Enterprise readiness

What "ready for a company" means for Métis, how each point is checked, the last figure, and what this repository cannot
check. A point counts only when a test or a run of the packaged app shows it on the version named here.

Version: `f0d04cb0f` on `main`, December 24, 2026. Windows figures: the packaged app on a hosted Windows PC, run 51715398142
of [`build.yml`](../.github/workflows/build.yml). How to repeat it: [runbooks/qa.md](runbooks/qa.md).

## 1. Nothing is lost

| Must be true | Checked by | Last result |
|---|---|---|
| No passage of speech is lost on a weak PC | `scripts/qa/measure-weak-pc.mjs`, fails the build | 0 lost, longest miss 3 words |
| Every step from first start to delete works | `scripts/qa/windows-walk.mjs`, started by hand | 15 of 15 |
| Power cut, dead window, dead speech helper, AI away, folder gone, network gone, damaged settings, second copy: nothing is lost and the screen says what happened | `scripts/qa/windows-long-use.mjs`, started by hand | 8 of 8. Every word is kept; after a power cut every word shown 10 s before it |
| Twelve meetings in a row are saved and memory does not grow | the same | 12 saved, 2,104 MB in the third, 1,836 MB in the last |
| Nothing keeps running after Quit | the walk | ended after 1 s |
| All automatic tests pass | `.github/workflows/build.yml` on every push | green on Linux, Windows and Mac |

## 2. Fast on a weak PC

Two processors, 4 GB, real speech into the microphone: 58 seconds of it, so an hour is not shown here (section 1, twelve
meetings, is). A version over a limit fails the build.

| | Target | Limit | Last result |
|---|---|---|---|
| Speech work for each second of speech | 0.5 s | 0.5 s | 0.22 s |
| First right words after Start | 6 s | 7 s | 3.6 s |
| Words lost, in passages of 10 or more | 0 | 0 | 0 |
| Memory of the whole app while listening | 1.5 GB | 1.5 GB | 1.29 GB |
| Processor at rest, of one core: bar shown | 6 % | 10 % | 2.5 % |
| Processor at rest, of one core: hidden | 1 % | 10 % | 2.7 %, **target not met** |
| Longest freeze of the screen | 200 ms | 1,000 ms | 51 ms |
| Start to a usable bar | 6 s | 6 s | 2.0 s |
| Speech models downloaded by itself | 1 | reported | 1 (161 MB) |

The last results above were measured with Whisper Base. A weak PC now gets TinyASR (70 MB,
[TINYASR-ENGINE.md](design/TINYASR-ENGINE.md)); figures for it in the packaged app are not yet here.

## 3. Fast with 2,000 saved meetings

| | Target | Limit | Last result |
|---|---|---|---|
| Start to a usable bar | 6 s | 30 s | 1.26 s |
| History: first rows, whole list | 1 s, 3 s | 5 s, 15 s | 0.34 s, 1.08 s |
| Search for a rare word: the first, the next | 1 s, 0.3 s | 5 s, 1.5 s | 0.39 s, 0.37 s, **target not met** |
| Open a meeting of one hour | 1 s | 5 s | 0.54 s |
| Mantu Intelligence tab: first figures | 1 s | 5 s | 0.06 s |
| Mantu Intelligence tab: complete | 1 s | 5 s | 2.2 to 3.3 s on first opening, in four runs, **target not met** |
| Full dashboard, slowest of seven pages | 1 s | 5 s | 0.6 to 1.0 s in 24 of 28 measurements, 2.1 to 2.9 s in the others, **target missed four times** |
| Longest freeze: History, search, a meeting | 200 ms | 1,000 ms | 78 ms |
| Longest freeze: full dashboard | 200 ms | 1,000 ms | 234 to 547 ms, once 1,391 ms, in 28 measurements, **target not met, limit passed once** |
| A letter typed during a meeting | 50 ms | 250 ms | 11.8 ms, worst 19 ms |
| First word of an answer about a past meeting | 2 s | 10 s | 0.13 s with a stand-in AI |

The rows on the Mantu Intelligence tab when complete and on the full dashboard give the range of four later runs
(51778950729, 51810078012, 51812745868 and 51819909310, December 24 and 25), not of the one named at the top. In the two
runs after them (51829519016 and 51834726650) the Relationships page places its dots in steps: the longest freeze of the
full dashboard was 109 and 156 ms, and the tab was complete after 2.0 and 4.6 s.

## 4. Right answers

| Must be true | Checked by |
|---|---|
| Nobody gets a name that was not said, shown or known, also without an invitation | the walk, row "Names" |
| A question starts on the cheapest model and goes up only when needed | `src/shared/routing.test.ts`, `src/shared/step-up-signal.test.ts`, `src/main/live-completion.test.ts` |
| A saved answer never answers a different question | `src/shared/general-answer-cache.test.ts` |
| History, search and Mantu Intelligence are complete with thousands of meetings | the long use, part A; `src/main/infra/storage/meetings-storage.test.ts` |
| A folder or a file that does not answer is "unknown", never "empty" | the long use, row "meetings folder moved away"; `src/main/brain/retract-meeting.test.ts` |

## 5. Protected data

| Must be true | Checked by |
|---|---|
| Every channel between window and app checks who is asking | `src/main/ipc/sender-auth.invariants.test.ts` |
| Windows are isolated and open links only from a list | `scripts/window-isolation.contract.test.ts` |
| Meetings are encrypted on disk by default, and a company can lock that | `src/main/transcripts.test.ts`, `src/main/infra/security/content-key-wrap.test.ts` |
| Every web address written out in the app's code is in [NETWORK-EGRESS.md](NETWORK-EGRESS.md), help and key pages as one group, and a company can allow only some hosts | `scripts/egress-docs.test.ts`, `src/main/net/egress-guard.test.ts` |
| The audit log holds no meeting title, and a change to it is seen | `src/main/audit-meeting-ref.test.ts`, `src/main/audit-log-chain.test.ts`, `scripts/verify-audit-log.mjs` |
| Deleting a meeting and forgetting a person take out everything taken from them | `src/main/brain/retract-meeting.test.ts`, `src/main/brain/forget-person.test.ts`, `src/main/lifecycle/removal-completeness.test.ts` |
| Each account on a computer sees only its own data | `src/main/memory-partition/memory-access.test.ts` |
| No secret in the code, no known serious weakness in what ships | secret scan, `npm audit` and the parts list in `build.yml`; `codeql.yml` |

The risks and what answers them are in the [threat model](security/THREAT-MODEL.md).

## 6. IT can run it

| Must be true | Checked by |
|---|---|
| Silent install, start and silent uninstall; the person's data stays | `scripts/qa/windows-install-check.mjs`, every Windows package |
| Every policy key is documented with its default and effect | `src/main/policy-keys-doc.test.ts`, [POLICY-KEYS.md](POLICY-KEYS.md) |
| A company policy file does not slow the app: with one in place its main process never stopped for more than 6 ms, limit 100 ms | `scripts/qa/measure-packaged.mjs`, every Windows package |
| Updates can be pinned or switched off, and no older version installs itself | `src/main/updater.test.ts` |
| The support file holds no personal data | `src/main/features/export/diagnostics-redaction.test.ts` |
| Every model that the app carries or downloads is named with its licence in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) | `scripts/third-party-notices.test.ts` |

Start with the [administrator guide](ADMIN-GUIDE.md) and the [Windows deployment guide](ENTERPRISE-DEPLOY-WINDOWS.md).

## 7. Not checked here

These need a machine, an account or a person that the hosted runs do not have:

- sound of a real Teams, Zoom or Meet call, and echo from loudspeakers;
- a company-managed PC: application control, Intune, a proxy with sign-in, endpoint protection;
- a real Microsoft 365 tenant, and Dust or command-line AI accounts;
- the signed installer and an update from one signed version to the next: the certificates are not in place yet;
- the app heard with a screen reader by a person who uses one.

Green rows mean that no fault is known in what was checked. They do not mean that no fault is left.

## Keep this page true

Change it in the pull request that changes a target, a limit or a check. After a run started by hand on `main`, replace the
version, the run and the results together.
