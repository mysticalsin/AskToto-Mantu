/** A saved meeting's date may be a full timestamp. The coach shows the local day. */
export function coachDay(value: string): string {
  if (!/^\d{4}-\d\d-\d\dT/.test(value)) return value
  const at = new Date(value)
  if (Number.isNaN(at.getTime())) return value
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}
