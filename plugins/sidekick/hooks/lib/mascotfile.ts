// Custom mascots as data: a JSON file per mascot that people can write, share and
// download. Pure (no `$`): register.tsx reads and writes the files, this module
// checks them and turns them into the `Mascot` shape the registry holds.
//
// A file is untrusted input (it may come from a URL), so everything is checked
// and bounded before it is drawn: size, name, palette, sprite grid, frame counts.
//
//   {
//     "format": "sidekick-mascot-1",
//     "name": "blob",                       lowercase letters, digits, hyphens
//     "palette": { "G": "#7fc3ea", ... },   one character each (not "."), up to 8 colors
//     "moods": {
//       "idle": [ { "sprite": [16 rows of 18 characters], "ms": 3600 }, ... ],
//       "thinking": [...], "happy": [...], "worried": [...], "alarmed": [...], "sleeping": [...]
//     }
//   }
//
// Only `idle` is required; a mood left out shows idle's first frame, still.
//
// A file can also hide a mascot: { "format": "sidekick-mascot-1", "name": "owl", "hidden": true }
// takes the owl out of the list (see mascots.ts for which folder wins).

import type { Mood } from '../../types'
import type { Palette, Sprite, Step } from './sprite'

// The grid every sprite is drawn on. Written out here, not imported from sprite.ts, so that
// `node tools/build-mascots.ts` can load this file (Node needs a `.ts` on every import path,
// which the engine's validator doesn't take in hooks/). A test keeps the two in step.
export const GRID_WIDTH = 18
export const GRID_HEIGHT = 16

export const FORMAT = 'sidekick-mascot-1'
export const MOOD_NAMES: readonly Mood[] = ['idle', 'thinking', 'happy', 'worried', 'alarmed', 'sleeping']

export const MAX_BYTES = 128 * 1024
export const MAX_COLORS = 8
export const MAX_FRAMES = 40
const MAX_STEP_MS = 60_000
const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/

export type MascotData = {
  name: string
  label: string
  palette: Palette
  moods: Record<Mood, readonly Step[]>
}

export type Parsed = { ok: true; data: MascotData } | { ok: false; error: string }

const fail = (error: string): Parsed => ({ ok: false, error })
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether `name` can name a mascot (and so its file). */
export const isValidName = (name: string): boolean => NAME.test(name)

/** What a file in a mascots folder says: a mascot, a mascot to hide, or what is wrong with it. */
export type Entry =
  | { ok: true; hidden: false; data: MascotData }
  | { ok: true; hidden: true; name: string }
  | { ok: false; error: string }

/** Reads a file of a mascots folder: `{ "hidden": true }` hides a name, anything else is a mascot. */
export function parseEntry(text: string): Entry {
  if (text.length <= MAX_BYTES) {
    try {
      const raw: unknown = JSON.parse(text)
      if (isRecord(raw) && raw.hidden === true) {
        if (raw.format !== FORMAT) return { ok: false, error: `"format" must be "${FORMAT}"` }
        if (typeof raw.name !== 'string' || !NAME.test(raw.name)) return { ok: false, error: '"name" must be lowercase letters, digits or hyphens' }
        return { ok: true, hidden: true, name: raw.name }
      }
    } catch {
      // not JSON: parseMascot says so
    }
  }
  const parsed = parseMascot(text)
  return parsed.ok ? { ok: true, hidden: false, data: parsed.data } : parsed
}

/** Checks a mascot file's text and returns the mascot, or the first thing wrong with it. */
export function parseMascot(text: string): Parsed {
  if (text.length > MAX_BYTES) return fail(`the file is over ${MAX_BYTES / 1024} KB`)
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return fail('it is not valid JSON')
  }
  if (!isRecord(raw)) return fail('it must be a JSON object')
  if (raw.format !== FORMAT) return fail(`"format" must be "${FORMAT}"`)
  if (typeof raw.name !== 'string' || !NAME.test(raw.name)) {
    return fail('"name" must be 1-24 lowercase letters, digits or hyphens, starting with a letter or digit')
  }
  const name = raw.name
  const label = typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim().slice(0, 40) : name

  if (!isRecord(raw.palette)) return fail('"palette" must be an object of single characters to #rrggbb colors')
  const palette: Palette = {}
  const entries = Object.entries(raw.palette)
  if (entries.length === 0 || entries.length > MAX_COLORS) return fail(`"palette" needs 1-${MAX_COLORS} colors`)
  for (const [key, value] of entries) {
    if ([...key].length !== 1 || key === '.' || key.trim() === '') {
      return fail(`palette key "${key}" must be one character, and not "." (that is transparent)`)
    }
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
      return fail(`palette color "${key}" must look like #d87757`)
    }
    palette[key] = parseInt(value.slice(1), 16)
  }

  if (!isRecord(raw.moods)) return fail('"moods" must be an object')
  for (const mood of Object.keys(raw.moods)) {
    if (!MOOD_NAMES.includes(mood as Mood)) return fail(`unknown mood "${mood}" (use ${MOOD_NAMES.join(', ')})`)
  }
  if (raw.moods.idle === undefined) return fail('"moods" needs an "idle" animation')

  const moods: Partial<Record<Mood, readonly Step[]>> = {}
  for (const mood of MOOD_NAMES) {
    const frames = raw.moods[mood]
    if (frames === undefined) continue
    if (!Array.isArray(frames) || frames.length === 0 || frames.length > MAX_FRAMES) {
      return fail(`${mood} needs 1-${MAX_FRAMES} frames`)
    }
    const steps: Step[] = []
    for (const [index, frame] of frames.entries()) {
      const where = `${mood} frame ${index + 1}`
      if (!isRecord(frame)) return fail(`${where} must be an object with "sprite" and "ms"`)
      const { sprite, ms } = frame
      if (!Array.isArray(sprite) || sprite.length !== GRID_HEIGHT) return fail(`${where}: "sprite" needs ${GRID_HEIGHT} rows`)
      for (const [y, row] of sprite.entries()) {
        if (typeof row !== 'string' || [...row].length !== GRID_WIDTH) return fail(`${where}, row ${y + 1}: needs ${GRID_WIDTH} characters`)
        for (const c of row) {
          if (c !== '.' && palette[c] === undefined) return fail(`${where}, row ${y + 1}: "${c}" is not in the palette`)
        }
      }
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > MAX_STEP_MS) {
        return fail(`${where}: "ms" must be 0-${MAX_STEP_MS}`)
      }
      if (ms === 0 && frames.length > 1) return fail(`${where}: "ms" can only be 0 in a mood with a single frame`)
      steps.push({ sprite: sprite as Sprite, ms })
    }
    moods[mood] = steps
  }
  // A mood left out holds idle's first frame.
  const idle = moods.idle!
  const still: readonly Step[] = [{ sprite: idle[0]!.sprite, ms: 0 }]
  return {
    ok: true,
    data: {
      name,
      label,
      palette,
      moods: Object.fromEntries(MOOD_NAMES.map(mood => [mood, moods[mood] ?? still])) as Record<Mood, readonly Step[]>,
    },
  }
}

/** A mascot as the text of its file, for `/sidekick mascot export` and for saving a download. */
export function serializeMascot(
  name: string,
  label: string,
  palette: Palette,
  stepsOf: (mood: Mood) => readonly Step[],
): string {
  const colors = Object.fromEntries(
    Object.entries(palette)
      .filter((entry): entry is [string, number] => entry[1] !== undefined)
      .map(([key, value]) => [key, `#${value.toString(16).padStart(6, '0')}`]),
  )
  const moods = Object.fromEntries(
    MOOD_NAMES.map(mood => [mood, stepsOf(mood).map(({ sprite, ms }) => ({ sprite: [...sprite], ms }))]),
  )
  const doc = { format: FORMAT, name, label, palette: colors, moods }
  // Indented, a sprite is one row per line: editable like the picture it is.
  return `${JSON.stringify(doc, null, 2)}\n`
}
