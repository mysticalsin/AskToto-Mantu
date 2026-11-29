/** Whether this Listen's presence join already told the room. Notice checks it and stays quiet. */

type Held = () => Promise<boolean>

let held: Held | null = null

/** Register the presence module's answer. Null keeps today's chat card. */
export function setPresenceHeld(next: Held | null): void {
  held = next
}

/** True only when the bot join for this Listen was accepted. Never throws. */
export async function presenceHeldThisListen(): Promise<boolean> {
  if (!held) return false
  try {
    return await held()
  } catch {
    return false
  }
}
