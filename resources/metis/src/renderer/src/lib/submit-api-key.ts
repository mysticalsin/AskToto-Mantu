/** Runs a key save; the company app answers `{ ok: false, error }` for a key it will not store. */
export async function submitApiKey(save: () => Promise<unknown>): Promise<void> {
  const result = (await save()) as { ok?: boolean; error?: string }
  if (result.ok === false) throw new Error(result.error || 'The key was not saved.')
}
