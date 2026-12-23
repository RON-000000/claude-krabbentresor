import { FACES, HATS, POSES, shellOf, SKIES } from './figure.ts'
import type { FaceId, HatId, Outfit, Pose, SkyId, Tone } from './figure.ts'

export type Crab = { pose: Pose; outfit: Outfit }

/** A crab as a word to pass on: krabbe:pose.hat.face.weather.color */
export function codeOf({ pose, outfit }: Crab): string {
  return `krabbe:${pose}.${outfit.hat}.${outfit.face}.${outfit.sky}.${shellOf(outfit.tone).base.slice(1)}`
}

/** The crab a text names, or undefined. Each part has to be one this version draws. */
export function crabOf(text: string): Crab | undefined {
  const m = /krabbe:([a-z]+)\.([a-z]+)\.([a-z]+)\.([a-z]+)\.([0-9a-f]{6})(?![0-9a-z])/.exec(text.toLowerCase())
  if (!m) return undefined
  const [, pose = '', hat = '', face = '', sky = '', hex = ''] = m
  if (!Object.hasOwn(POSES, pose) || !Object.hasOwn(HATS, hat) || !Object.hasOwn(FACES, face) || !Object.hasOwn(SKIES, sky)) return undefined
  return { pose: pose as Pose, outfit: { hat: hat as HatId, face: face as FaceId, sky: sky as SkyId, tone: `#${hex}` as Tone } }
}
