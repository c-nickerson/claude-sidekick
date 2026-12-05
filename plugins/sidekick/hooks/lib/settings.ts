// Sidekick's settings and state: JSON files in <project>/.claude/plugins/sidekick/, and nowhere
// else. Nothing goes to Claude Code's user-level files (no `userConfig`, no `$.store`), so
// everything Sidekick keeps stays inside the project. Pure helpers: no `$`, no state.

import type { LogFile } from '../../types'

/** Sidekick's folder in the project: everything it keeps is in here. */
export const SIDEKICK_DIR = '.claude/plugins/sidekick'
/** Where that folder was until 0.2.2: a project that still has it is told to move it. */
export const OLD_SIDEKICK_DIR = '.claude/sidekick'

/** What the person sets: one key per setting, any left out takes its default. */
export const SETTINGS_FILE = `${SIDEKICK_DIR}/settings.json`
/** What Sidekick remembers between sessions: on/off, and which log each session writes. */
export const STATE_FILE = `${SIDEKICK_DIR}/state.json`

/**
 * Every setting's default. The plugin ships the same values as `settings.default.json`, for
 * reference only (Sidekick never reads that file); `node tools/test.mjs` fails if they differ.
 */
export const DEFAULT_SETTINGS = {
  mods: ['summaries', 'session-log', 'context-reminders', 'mascot'],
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
  checkForUpdates: true,
} as const

export type Settings = Readonly<Record<string, unknown>>
export type State = { enabled: boolean; logs: Readonly<Record<string, LogFile>> }

/** `parts` joined onto `root` with the root's own separator (\ on Windows). */
export function joinPath(root: string, ...parts: string[]): string {
  const sep = root.includes('\\') ? '\\' : '/'
  const tail = parts.join('/').split('/').filter(part => part !== '')
  return [root.replace(/[\\/]+$/, ''), ...tail].join(sep)
}

/**
 * Personal settings on top of SETTINGS_FILE, for one person's copy of the project (meant to stay
 * out of git): any key it sets wins over the shared file's.
 */
export const LOCAL_SETTINGS_FILE = `${SIDEKICK_DIR}/settings.local.json`

/** The settings that apply: the shared file's keys, each one the local file also sets taking its value. */
export function mergeSettings(shared: Settings, local: Settings): Settings {
  return { ...shared, ...local }
}

/**
 * Whether a key Sidekick changes (in `/sidekick config`) is saved in the local
 * file: only when that file already sets it, since its value would otherwise hide the change.
 */
export function savesLocally(localText: string | undefined, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(parseObject(localText), key)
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
 * Built-in mods that were removed (0.2.0: the usage log). A `mods` list that still names one
 * skips it.
 */
export const REMOVED_MODS: readonly string[] = ['usage-log']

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

const isLogFile = (value: unknown): value is LogFile =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as LogFile).path === 'string' &&
  typeof (value as LogFile).number === 'number' &&
  typeof (value as LogFile).slug === 'string'

/** The state file read leniently: on unless it says `false`, and only well-formed log entries. */
export function parseState(text: string | undefined): State {
  const raw = parseObject(text)
  const logs: Record<string, LogFile> = {}
  const listed = raw.logs
  if (typeof listed === 'object' && listed !== null) {
    for (const [id, file] of Object.entries(listed)) if (isLogFile(file)) logs[id] = file
  }
  return { enabled: raw.enabled !== false, logs }
}

/** The state file's text with this session's log recorded. */
export function withLog(text: string | undefined, sessionId: string, file: LogFile): string {
  return withKey(text, 'logs', { ...parseState(text).logs, [sessionId]: file })
}

