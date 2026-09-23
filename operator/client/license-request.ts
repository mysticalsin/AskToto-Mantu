/** The lifetime option has its own wire discriminator; time-bound requests keep the old shape. */
export function licenseGenerateRequest(value: string): { duration: 'lifetime' } | { days: number } {
  return value === 'lifetime' ? { duration: 'lifetime' } : { days: Number(value) }
}
