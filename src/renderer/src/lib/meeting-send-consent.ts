export type MeetingSendChoice = 'agree' | 'decline'

const agreed = new Set<string>()
const declined = new Set<string>()
let opener: ((id: string) => void) | null = null
let openId: string | null = null

export function meetingFileId(file?: string | null, startedAt?: number | null): string {
  if (file) {
    const base = file.split(/[/\\]/).pop()
    if (base) return base
  }
  return startedAt ? String(startedAt) : ''
}

export function meetingSendAgreed(id: string): boolean {
  return !!id && agreed.has(id)
}

export function meetingSendDeclined(id: string): boolean {
  return !!id && declined.has(id)
}

export function noteMeetingSendChoice(id: string, choice: MeetingSendChoice): void {
  if (!id) return
  if (choice === 'agree') {
    agreed.add(id)
    declined.delete(id)
    return
  }
  declined.add(id)
  agreed.delete(id)
}

export function noteMeetingSendChoices(ids: readonly string[], choice: MeetingSendChoice): void {
  for (const id of ids) noteMeetingSendChoice(id, choice)
}

export function setMeetingSendCardOpener(fn: ((id: string) => void) | null): void {
  opener = fn
}

export function requestMeetingSendCard(id: string): void {
  if (id) opener?.(id)
}

export function setOpenMeetingSendId(id: string | null): void {
  openId = id
}

/** Skip, close or quit while the card is up: durable Don't send, never an implied Agree. */
export function declineOpenMeetingSend(): void {
  const id = openId
  if (!id || meetingSendAgreed(id) || meetingSendDeclined(id)) return
  noteMeetingSendChoice(id, 'decline')
  openId = null
  void window.toto.meetingSendConsentWrite({ id, choice: 'decline' }).catch(() => {})
}
