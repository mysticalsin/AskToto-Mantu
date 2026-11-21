/** The account named in the sign-in sentence. A missing domain must not repeat "your". */
export function signInAccountPhrase(domain: string | null | undefined): string {
  const trimmed = domain?.trim()
  if (trimmed) return `your @${trimmed} Microsoft account`
  return 'your organization Microsoft account'
}
