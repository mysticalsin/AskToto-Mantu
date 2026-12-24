/**
 * background-lines.ts: lines on their way into a log file, so that logging never waits for the disk in the main process.
 * They go out one batch after another, in the order they were added.
 */
export class BackgroundLines {
  private waiting = ''
  private writing = ''
  private turn: Promise<void> = Promise.resolve()
  private scheduled = false

  constructor(private readonly append: (text: string) => Promise<unknown>) {}

  add(text: string): void {
    this.waiting += text
    if (this.scheduled) return
    this.scheduled = true
    // In an event of its own: the lines of one event go out together, and those of the last one are still here to take.
    setImmediate(() => {
      this.turn = this.turn.then(() => this.write())
    })
  }

  private async write(): Promise<void> {
    this.scheduled = false
    this.writing = this.waiting
    this.waiting = ''
    try {
      if (this.writing) await this.append(this.writing)
    } catch {
      /* a log that cannot be written never disturbs the app */
    }
    this.writing = ''
  }

  /** Hands over what is not on the disk yet, to a caller that writes it at once. A batch on its way may arrive twice. */
  take(): string {
    const rest = this.writing + this.waiting
    this.writing = ''
    this.waiting = ''
    return rest
  }

  /** Resolves once no batch is on its way. */
  settled(): Promise<void> {
    return this.turn
  }
}
