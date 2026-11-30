// The mascots the pane can show. Pure, no `$`: register.tsx reads the files and hands
// their text to `loadMascots`, which checks them (mascotfile.ts) and fills the registry.
//
// Two folders, read in this order; the second wins by name:
//   1. the plugin's own `mascots/`            (shipped; replaced by an update)
//   2. `<project>/.claude/plugins/sidekick/mascots/`  (yours, in this project)
// Nothing outside the project is read. A file `<name>.json` there is a mascot, and
// replaces a shipped mascot of that name. A file with `"hidden": true` removes the name instead: that is how to
// drop a shipped mascot without touching the plugin's folder.

import type { Mood } from '../../types'
import { parseEntry } from './mascotfile'
import type { MascotData } from './mascotfile'
import type { Palette, Step } from './sprite'

export type Mascot = {
  /** What the pane calls it: "Sidekick the fox". */
  label: string
  palette: Palette
  stepsOf: (mood: Mood) => readonly Step[]
}

export type Origin = 'shipped' | 'project'

/** One folder's files, as register.tsx read them. */
export type Layer = { origin: Origin; files: readonly { name: string; text: string }[] }

export const DEFAULT_MASCOT = 'fox'

// A last resort so the pane draws something if no file loads: a blob that does not move.
const BLOB = [
  '..................',
  '..................',
  '....BBBBBBBBBB....',
  '...BBBBBBBBBBBB...',
  ...Array.from({ length: 9 }, () => '..BBBBBBBBBBBBBB..'),
  '...BBBBBBBBBBBB...',
  '....BBBBBBBBBB....',
  '..................',
]
const FALLBACK: Mascot = {
  label: 'blob',
  palette: { B: 0x7fc3ea },
  stepsOf: () => [{ sprite: BLOB, ms: 0 }],
}

let registry = new Map<string, Mascot>()
let origins = new Map<string, Origin>()

/** The mascot to draw when the registry is empty (no file could be read). */
export const fallbackMascot = (): Mascot => FALLBACK

export function mascotFromData(data: MascotData): Mascot {
  return { label: data.label, palette: data.palette, stepsOf: mood => data.moods[mood] }
}

/**
 * Fills the registry from the folders' files, in order. Returns what it could not use,
 * each as "<origin> <file>: <why>". A bad file never stops the rest.
 */
export function loadMascots(layers: readonly Layer[]): string[] {
  const next = new Map<string, Mascot>()
  const from = new Map<string, Origin>()
  const skipped: string[] = []
  for (const { origin, files } of layers) {
    for (const { name: file, text } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
      const entry = parseEntry(text)
      if (!entry.ok) {
        skipped.push(`${origin}/${file}: ${entry.error}`)
        continue
      }
      const name = entry.hidden ? entry.name : entry.data.name
      if (`${name}.json` !== file) {
        skipped.push(`${origin}/${file}: "name" must match the file name`)
        continue
      }
      if (entry.hidden) {
        next.delete(name)
        from.delete(name)
      } else {
        next.set(name, mascotFromData(entry.data))
        from.set(name, origin)
      }
    }
  }
  registry = next
  origins = from
  return skipped
}

/** Every mascot that can be picked, built-in first (the order the folders gave them). */
export const enabledNames = (): string[] => [...registry.keys()]

export const mascotOf = (name: string): Mascot | undefined => registry.get(name)

/** Which folder the mascot of this name came from. */
export const originOf = (name: string): Origin | undefined => origins.get(name)

/** The mascot a setting asks for; anything unknown is the fox, else the first there is. */
export function mascotNamed(value: unknown): string {
  if (typeof value === 'string' && registry.has(value)) return value
  return registry.has(DEFAULT_MASCOT) ? DEFAULT_MASCOT : (enabledNames()[0] ?? DEFAULT_MASCOT)
}

/** What to draw for `name`: the mascot, else the first there is, else the blob. */
export function drawable(name: string): Mascot {
  return registry.get(name) ?? registry.get(mascotNamed(undefined)) ?? FALLBACK
}
