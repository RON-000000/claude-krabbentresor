import type { EngineInterface } from 'claude-code'

import { crabOf } from './code.ts'
import type { Crab } from './code.ts'

// One small file in Claude's own folder holds the favorite crab, so that every crab mod finds the same one.
async function fileOf($: EngineInterface): Promise<string> {
  const own = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  const home = await $.env.get('HOME').catch(() => undefined)
  return `${own || `${home || (await $.env.get('USERPROFILE').catch(() => '')) || ''}/.claude`}/krabbe.json`
}

/** The code of the favorite crab, or '' where there is none. */
export async function readFavorite($: EngineInterface): Promise<string> {
  try {
    const file = await fileOf($)
    if (!(await $.fs.exists(file))) return ''
    const code: unknown = JSON.parse(String(await $.fs.read(file))).code
    return typeof code === 'string' && crabOf(code) ? code : ''
  } catch {
    return ''
  }
}

/** Keeps a crab as the favorite of every mod; '' lets chance pick again. */
export async function writeFavorite($: EngineInterface, code: string): Promise<void> {
  await $.fs.write(await fileOf($), `${JSON.stringify({ code: crabOf(code) ? code : '' })}\n`)
}

/** A mod's own setting first, then the favorite all share. */
export const favoriteOf = (own: unknown, shared: string): Crab | undefined => crabOf(String(own ?? '')) ?? crabOf(shared)
