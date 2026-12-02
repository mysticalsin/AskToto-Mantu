import { planMigration } from './migrate'

export async function runBrainStructureCli(
  argv: string[],
  root: string
): Promise<{ code: number; stdout: string }> {
  const dry = argv[0] === 'brain' && argv[1] === 'migrate' && argv[2] === '--dry-run'
  if (!dry) return { code: 2, stdout: '' }
  const plan = await planMigration(root)
  const lines = [...plan.moves, ...plan.projections].map((move) => move.to)
  return { code: 0, stdout: `${lines.join('\n')}\n` }
}
