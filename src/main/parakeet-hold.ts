/**
 * Whether the speech helper must stay loaded. Unloading it mid-meeting means the next sentence is spoken into
 * a cold model and can miss its decode budget.
 */
let held: () => boolean = () => false

export function holdParakeetWhile(predicate: () => boolean): void {
  held = predicate
}

export function parakeetHeld(): boolean {
  return held()
}
