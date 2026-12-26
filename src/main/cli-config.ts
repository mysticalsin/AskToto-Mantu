/** One CLI provider's one-shot Ask adapter and zero-token status probe (see cli.ts, cli-extra-adapters.ts). */
export interface CliConfig {
  bin: string
  // Builds the argv list. Prompt and system content are delivered via stdin, never as argv
  // args — prevents transcript/system text from appearing in `ps -ww` / /proc/<pid>/cmdline.
  buildArgs(opts: { model: string }): string[]
  parseLine(line: string): string | null
  /** True when `line` is the stream's own verified terminal marker. Optional — only implemented where
   *  the terminal-line schema is confirmed (claude-cli's `type:'result'`); left unset for providers
   *  whose terminal marker is unverified. When it matches, runCliStream settles + aborts immediately
   *  instead of waiting for process exit — claude-cli's own global hooks can keep the child alive well
   *  past the result line, which would otherwise trip the idle watchdog into a false timeout. */
  isResultLine?(line: string): boolean
  /** The CLI's own error text when `line` is a terminal marker reporting a FAILED run, else null.
   *  Optional, and only meaningful next to isResultLine: a failure-shaped terminal line ships zero text
   *  deltas, so settling it as success hands the renderer a blank answer AND strands the ask — the
   *  caller's provider waterfall only ever advances from onError. */
  errorResultLine?(line: string): string | null
  /** Set where a delta is the finished answer: a stall after it still completes the ask, unless this returns
   *  true for a line that arrived after the last delta (more work started), which fails over instead. */
  startsNewWork?(line: string): boolean
  /** Both CLIs run in a throwaway empty temp cwd: never the user's project, and no project instructions load. */
  useTmpCwd: boolean
  /** Zero-token status command for checkCliSession (default: the claude / codex ones). */
  statusArgs?: string[]
  /** For a CLI with no status command: true when its stored login exists (a file check, never read). */
  loginPresent?: () => Promise<boolean>
  pingOnText?: boolean // plain-text output: any output line is a sign of life (a long answer is not idle)
}
