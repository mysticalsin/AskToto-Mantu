/** A saved meeting's date may be a full timestamp. The coach shows the local day. */
export function coachDay(value: string): string {
  if (!/^\d{4}-\d\d-\d\dT/.test(value)) return value
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return value
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

/** Every saved timestamp in a text as the local day. Only the form that Métis writes, with milliseconds: a moment that
 *  somebody typed or said stays as it is. */
export function daysForTimestamps(text: string): string {
  return text.replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, coachDay)
}
