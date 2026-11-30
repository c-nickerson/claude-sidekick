// Sidekick's settings and state: two JSON files in <project>/.claude/sidekick/, and nowhere
// else. Nothing goes to Claude Code's user-level files (no `userConfig`, no `$.store`), so
// everything Sidekick keeps stays inside the project. Pure helpers: no `$`, no state.

/** What the person sets: one key per setting, any left out takes its default. */
export const SETTINGS_FILE = '.claude/sidekick/settings.json'
/** What Sidekick remembers between sessions: whether it is on. */
export const STATE_FILE = '.claude/sidekick/state.json'

/**
 * Every setting's default. The plugin ships the same values as `settings.default.json`, for
 * reference only (Sidekick never reads that file); `node tools/test.mjs` fails if they differ.
 */
export const DEFAULT_SETTINGS = {
  mods: ['summaries', 'context-reminders', 'mascot'],
  autoOpen: true,
  width: 40,
  summaryMode: 'fork',
  summaryModel: 'claude-haiku-5-5',
  summaryEffort: 'session',
  summaryEvery: 1,
  cautionPercent: 50,
  alertPercent: 75,
  mascot: 'fox',
  cacheTtl: '5m',
  keepWarmMaxIdle: 30,
  animate: true,
  afterTurn: [],
} as const

export type Settings = Readonly<Record<string, unknown>>
export type State = { enabled: boolean }

/** `parts` joined onto `root` with the root's own separator (\ on Windows). */
export function joinPath(root: string, ...parts: string[]): string {
  const sep = root.includes('\\') ? '\\' : '/'
  const tail = parts.join('/').split('/').filter(part => part !== '')
  return [root.replace(/[\\/]+$/, ''), ...tail].join(sep)
}

/** A JSON object from a file's text; missing, broken or not an object reads as `{}`. */
export function parseObject(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Settings that turned into mods: `keepCacheWarm: true` is the `keep-warm` mod. `trackUsage` was
 * the usage log, which is gone. Read only from a file with no `mods` key, and dropped when
 * Sidekick next writes the settings file.
 */
const RETIRED: readonly (readonly [key: string, mod: string | null])[] = [
  ['keepCacheWarm', 'keep-warm'],
  ['trackUsage', null],
]

/**
 * Built-in mods that were removed (0.2.0: the session log and the usage log).
 * A `mods` list that still names one skips it.
 */
export const REMOVED_MODS: readonly string[] = ['session-log', 'usage-log']

/**
 * The mods that are on, in the order they run: the `mods` list as written (names trimmed, each
 * once, removed built-ins skipped), else the defaults plus whatever the retired keys turned on.
 */
export function pickMods(s: Settings): string[] {
  if (Array.isArray(s.mods)) {
    const names = s.mods
      .filter((n): n is string => typeof n === 'string')
      .map(n => n.trim())
      .filter(n => n !== '' && !REMOVED_MODS.includes(n))
    return [...new Set(names)]
  }
  const list: string[] = [...DEFAULT_SETTINGS.mods]
  for (const [key, mod] of RETIRED) if (mod !== null && s[key] === true && !list.includes(mod)) list.push(mod)
  return list
}

/**
 * The settings file's text with one key set. A file that still has a retired key gets the `mods`
 * list those keys meant, and loses the keys; every other key is kept as it was.
 */
export function withSetting(text: string | undefined, key: string, value: unknown): string {
  const raw = parseObject(text)
  const isOld = RETIRED.some(([old]) => old in raw)
  const kept = Object.fromEntries(Object.entries(raw).filter(([k]) => !RETIRED.some(([old]) => old === k)))
  return `${JSON.stringify({ ...kept, ...(isOld ? { mods: pickMods(raw) } : {}), [key]: value }, null, 2)}\n`
}

/** The file's text with one key set, every other key kept as it was. */
export function withKey(text: string | undefined, key: string, value: unknown): string {
  return `${JSON.stringify({ ...parseObject(text), [key]: value }, null, 2)}\n`
}

/** The state file read leniently: on unless it says `false`. Keys it doesn't know are left alone. */
export function parseState(text: string | undefined): State {
  return { enabled: parseObject(text).enabled !== false }
}

