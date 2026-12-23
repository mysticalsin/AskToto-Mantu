# Accent colour used as text

## Problem
The brand fill colour (`--color-accent`, `--cl-primary`, `#7f00da`) is also used for text and icons on the dark surfaces.
Measured in the running app: 2.2:1 to 2.5:1 on the Settings links "Report issue", "Report issue / idea" and
"Show device names". The count of history lines beside "Show Transcript" measured 4.37:1. AA needs 4.5:1.

## Change
Text and icons take `--color-accent-text` (`#b388f0`), the token that already exists for this. Fills, borders and
focus rings keep the fill colour. The line count loses its extra opacity. No layout, size or wording changes.

## Check
`src/renderer/src/accent-text.test.ts` fails when a component colours text with a fill token.
