// Sidekick's settings and state: two JSON files in <project>/.claude/sidekick/, and nowhere
// else. Nothing goes to Claude Code's user-level files (no `userConfig`, no `$.store`), so
// everything Sidekick keeps stays inside the project. Pure helpers: no `$`, no state.

import type { LogFile } from '../../types'

/** What the person sets: one key per setting, any left out takes its default. */
export const SETTINGS_FILE = '.claude/sidekick/settings.json'
/** What Sidekick remembers between sessions: on/off, and which log each session writes. */
export const STATE_FILE = '.claude/sidekick/state.json'

/**
 * Every setting's default. The plugin ships the same values as `settings.default.json`, for
 * reference only (Sidekick never reads that file); `node tools/test.mjs` fails if they differ.
 */
export const DEFAULT_SETTINGS = {
  autoOpen: true,
  width: 40,
  summaryMode: 'fork',
  summaryModel: 'claude-haiku-5-5',
  summaryEffort: 'session',
  summaryEvery: 1,
  cautionPercent: 50,
  alertPercent: 75,
  mascot: 'fox',
  trackUsage: false,
  keepCacheWarm: false,
  cacheTtl: '5m',
  keepWarmMaxIdle: 30,
  animate: true,
} as const

export type Settings = Readonly<Record<string, unknown>>
export type State = { enabled: boolean; logs: Readonly<Record<string, LogFile>> }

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
