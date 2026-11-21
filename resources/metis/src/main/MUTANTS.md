# Speech-pack boot order mutants

The checker exit is 0 when the reachable synchronous path registers speech before the first boot window.
A non-zero exit means that mutant is killed.

M4, M5, M6, M10, M12, and the microtask and timeout wrappers used to survive a source-offset walk.
M1, M7, M8, M9, and M11 stay killed.

| mutant | checker exit |
|---|---|
| real index.ts | 0 |
| M1 | 1 |
| M4 | 1 |
| M5 | 1 |
| M6 | 1 |
| M7 | 1 |
| M8 | 1 |
| M9 | 1 |
| M10 | 1 |
| M11 | 1 |
| M12 | 1 |
| microtask | 1 |
| timeout | 1 |
| decoy-computed | 1 |

