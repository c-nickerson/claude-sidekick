// A Sidekick mod of your own: `<project>/.claude/plugins/sidekick/mods/<name>/mod.json`, a list of
// rules ("when this happens, if this holds, do these things") that Sidekick interprets. Mods are
// data, never code, and a mod folder may come from a download, so nothing in one is trusted:
// every file is checked here, and one that fails is skipped with a reason and never run.
// The format is docs/src/reference/mod-format.md; the design, docs-old/MODS.md.
// Pure helpers: no `$`, no state.

import type { Mood } from '../../types'
import { SIDEKICK_DIR } from './settings'

/** The file in a mod's folder that says what it does. */
export const MOD_FILE = 'mod.json'
/** Where the project's own mods live, relative to the project root. */
export const MOD_FOLDER = `${SIDEKICK_DIR}/mods`

export const LIMITS = {
  /** mod.json's largest size, in characters. */
  fileSize: 64 * 1024,
  nameLength: 40,
  rules: 32,
  actionsPerRule: 8,
  text: 500,
  label: 40,
  description: 200,
  contains: 100,
  options: 32,
  /** The `every` trigger's shortest interval, and its longest (a day). */
  everyMinutes: 5,
  everyMinutesMax: 24 * 60,
} as const

export type Trigger = 'session.start' | 'prompt' | 'turn.start' | 'turn.complete' | 'context' | 'compact' | 'every' | 'command'
const TRIGGERS: readonly Trigger[] = ['session.start', 'prompt', 'turn.start', 'turn.complete', 'context', 'compact', 'every', 'command']

/** What a mod may set the mascot to: any mood but sleeping, which means Sidekick is asleep. */
export type ModMood = Exclude<Mood, 'sleeping'>
const MOODS: readonly ModMood[] = ['idle', 'thinking', 'happy', 'worried', 'alarmed']

export type Action =
  | { kind: 'toast' | 'status' | 'note'; text: string }
  | { kind: 'mood'; mood: ModMood }
  | { kind: 'suggest'; label: string; prompt: string }
  | { kind: 'fill'; text: string }
  | { kind: 'write'; file: string; text: string; mode: 'append' | 'replace' }

const ACTIONS = ['toast', 'status', 'note', 'mood', 'suggest', 'fill', 'write'] as const

export type Conditions = {
  context?: { above?: number; below?: number }
  turn?: { every: number; from: number }
  promptContains?: string
  answerContains?: string
  /** Local hours, `from` included and `to` not; `from > to` wraps past midnight. */
  hours?: { from: number; to: number }
}

export type Rule = {
  on: Trigger
  /** `context`: the fill, in percent, whose upward crossing fires the rule. */
  above?: number
  /** `every`: minutes between firings. */
  minutes?: number
  /** `command`: the word after `/sidekick`. */
  word?: string
  when: Conditions
  actions: Action[]
}

export type UserMod = {
  name: string
  description: string
  options: Readonly<Record<string, string | number | boolean>>
  rules: Rule[]
}

/**
 * The words `/sidekick` answers itself, or keeps for itself: no mod may take one for its
 * `command` trigger. `mod` and `mods` are kept for managing mods (downloading one, say).
 */
export const COMMAND_WORDS = ['close', 'sleep', 'ask', 'note', 'status', 'config', 'help', 'mod', 'mods'] as const

/** Template names a text may use, besides `option.<key>`. `args` only on a `command` rule. */
const TEMPLATES = ['turn', 'context', 'elapsed', 'model', 'prompt', 'args'] as const

/** Parts of the format that are designed but not built yet: named so the reason says so. */
const LATER: Readonly<Record<string, string>> = {
  ask: 'questions for the turn fork are',
  tool: 'the tool trigger and condition are',
  failed: 'the failed condition is',
  field: 'the field condition is',
  filesChanged: 'the filesChanged condition is',
  problems: 'the problems condition is',
  sound: 'the sound action is',
}
const later = (key: string): string => `${LATER[key] ?? `${key} is`} not in this version of Sidekick yet`

const FOLDER_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const WORD = /^[a-z][a-z0-9-]{0,23}$/
const OPTION_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const HOURS = /^(\d{2})-(\d{2})$/

/** Why a folder name can't be a mod's name, or null if it can. `reserved` holds the built-ins. */
export function folderProblem(name: string, reserved: readonly string[]): string | null {
  if (!FOLDER_NAME.test(name) || name.length > LIMITS.nameLength) {
    return `the folder name must be kebab-case (a-z, 0-9, -), at most ${LIMITS.nameLength} characters`
  }
  if (reserved.includes(name)) return `${name} is a built-in mod's name`
  return null
}

/** A check that failed: carries where in the file, for the reason. */
class Bad extends Error {}
const bad = (at: string, why: string): never => {
  throw new Bad(`${at}: ${why}`)
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function onlyKeys(value: Record<string, unknown>, at: string, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue
    if (key in LATER) bad(`${at}.${key}`, later(key))
    bad(at, `unknown key "${key}"${allowed.length > 0 ? ` (allowed: ${allowed.join(', ')})` : ''}`)
  }
}

function text(value: unknown, at: string, max: number = LIMITS.text): string {
  if (typeof value !== 'string' || value.trim() === '') bad(at, 'must be text')
  const s = value as string
  if (s.length > max) bad(at, `at most ${max} characters`)
  return s
}

function number(value: unknown, at: string, min: number, max: number, isInteger = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (isInteger && !Number.isInteger(value))) {
    bad(at, `must be ${isInteger ? 'a whole number' : 'a number'}`)
  }
  const n = value as number
  if (n < min || n > max) bad(at, `must be between ${min} and ${max}`)
  return n
}

/** Checks every `{{name}}` in a text: known, an option this mod has, `args` only where there are any. */
function templates(s: string, at: string, options: Readonly<Record<string, unknown>>, isCommand: boolean): string {
  for (const match of s.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) {
    const name = match[1] ?? ''
    if (name.startsWith('option.')) {
      if (!(name.slice('option.'.length) in options)) bad(at, `{{${name}}}: no such option`)
    } else if (name === 'tool' || name.startsWith('field.')) {
      bad(at, `{{${name}}}: ${later(name === 'tool' ? 'tool' : 'field')}`)
    } else if (!(TEMPLATES as readonly string[]).includes(name)) {
      bad(at, `{{${name}}}: unknown template (known: ${TEMPLATES.join(', ')}, option.<key>)`)
    } else if (name === 'args' && !isCommand) {
      bad(at, '{{args}} only goes in a rule on the command trigger')
    }
  }
  return s
}

function conditions(value: unknown, at: string): Conditions {
  if (value === undefined) return {}
  if (!isObject(value)) return bad(at, 'must be an object')
  onlyKeys(value, at, ['context', 'turn', 'promptContains', 'answerContains', 'hours'])
  const out: Conditions = {}
  if (value.context !== undefined) {
    const c = value.context
    if (!isObject(c)) return bad(`${at}.context`, 'must be an object, like { "above": 60 }')
    onlyKeys(c, `${at}.context`, ['above', 'below'])
    if (c.above === undefined && c.below === undefined) bad(`${at}.context`, 'needs "above", "below" or both')
    out.context = {}
    if (c.above !== undefined) out.context.above = number(c.above, `${at}.context.above`, 0, 100)
    if (c.below !== undefined) out.context.below = number(c.below, `${at}.context.below`, 0, 100)
  }
  if (value.turn !== undefined) {
    const t = value.turn
    if (!isObject(t)) return bad(`${at}.turn`, 'must be an object, like { "every": 5 }')
    onlyKeys(t, `${at}.turn`, ['every', 'from'])
    if (t.every === undefined && t.from === undefined) bad(`${at}.turn`, 'needs "every", "from" or both')
    const every = t.every === undefined ? 1 : number(t.every, `${at}.turn.every`, 1, 10000, true)
    const from = t.from === undefined ? every : number(t.from, `${at}.turn.from`, 1, 10000, true)
    out.turn = { every, from }
  }
  if (value.promptContains !== undefined) out.promptContains = text(value.promptContains, `${at}.promptContains`, LIMITS.contains)
  if (value.answerContains !== undefined) out.answerContains = text(value.answerContains, `${at}.answerContains`, LIMITS.contains)
  if (value.hours !== undefined) {
    const match = typeof value.hours === 'string' ? HOURS.exec(value.hours) : null
    const from = Number(match?.[1])
    const to = Number(match?.[2])
    if (match === null || from > 23 || to > 24 || from === to) bad(`${at}.hours`, 'must be "HH-HH", like "09-17" (from 00 to 24, two different hours)')
    out.hours = { from, to }
  }
  return out
}

function action(value: unknown, at: string, options: Readonly<Record<string, unknown>>, isCommand: boolean): Action {
  if (!isObject(value) || Object.keys(value).length !== 1) {
    return bad(at, 'each action is an object with one key, like { "toast": "Hello" }')
  }
  const [kind = ''] = Object.keys(value)
  const v = value[kind]
  const where = `${at}.${kind}`
  const t = (s: unknown, w: string, max?: number): string => templates(text(s, w, max), w, options, isCommand)
  switch (kind) {
    case 'toast':
    case 'status':
    case 'note':
      return { kind, text: t(v, where) }
    case 'mood': {
      const mood = MOODS.find(m => m === v)
      return mood === undefined ? bad(where, `must be one of ${MOODS.join(', ')}`) : { kind, mood }
    }
    case 'suggest': {
      if (!isObject(v)) return bad(where, 'must be { "label": "...", "prompt": "..." }')
      onlyKeys(v, where, ['label', 'prompt'])
      return { kind, label: t(v.label, `${where}.label`, LIMITS.label), prompt: t(v.prompt, `${where}.prompt`) }
    }
    case 'fill': {
      if (!isObject(v)) return bad(where, 'must be { "text": "..." }')
      onlyKeys(v, where, ['text'])
      return { kind, text: t(v.text, `${where}.text`) }
    }
    case 'write': {
      if (!isObject(v)) return bad(where, 'must be { "file": "...", "text": "...", "mode": "append" or "replace" }')
      onlyKeys(v, where, ['file', 'text', 'mode'])
      const file = text(v.file, `${where}.file`, 64)
      // A bare name in the mod's own folder, and never its own mod.json.
      if (!FILE_NAME.test(file) || file.includes('..') || file.toLowerCase() === MOD_FILE) {
        bad(`${where}.file`, `must be a plain file name in the mod's folder (no / or \\ or .., not ${MOD_FILE})`)
      }
      if (v.mode !== undefined && v.mode !== 'append' && v.mode !== 'replace') bad(`${where}.mode`, 'must be "append" or "replace"')
      return { kind, file, text: t(v.text, `${where}.text`), mode: v.mode === 'replace' ? 'replace' : 'append' }
    }
    case 'skill':
      return bad(where, 'skill runs were removed from Sidekick in 0.2.2')
    default:
      if (kind in LATER) return bad(where, later(kind))
      return bad(at, `unknown action "${kind}" (known: ${ACTIONS.join(', ')})`)
  }
}

function rule(value: unknown, at: string, options: Readonly<Record<string, unknown>>): Rule {
  if (!isObject(value)) return bad(at, 'must be an object')
  const on = TRIGGERS.find(name => name === value.on)
  if (on === undefined) {
    if (value.on === 'tool') bad(`${at}.on`, later('tool'))
    return bad(`${at}.on`, `must be one of ${TRIGGERS.join(', ')}`)
  }
  const extra = on === 'context' ? ['above'] : on === 'every' ? ['minutes'] : on === 'command' ? ['word'] : []
  onlyKeys(value, at, ['on', 'when', 'do', ...extra])
  const out: Rule = { on, when: conditions(value.when, `${at}.when`), actions: [] }
  if (on === 'context') out.above = number(value.above, `${at}.above`, 1, 100)
  if (on === 'every') out.minutes = number(value.minutes, `${at}.minutes`, LIMITS.everyMinutes, LIMITS.everyMinutesMax, true)
  if (on === 'command') {
    const word = value.word
    if (typeof word !== 'string' || !WORD.test(word)) bad(`${at}.word`, 'must be one lowercase word (a-z, 0-9, -), at most 24 characters')
    if ((COMMAND_WORDS as readonly string[]).includes(word as string)) bad(`${at}.word`, `"${String(word)}" is one of /sidekick's own words`)
    out.word = word as string
  }
  const actions = value.do
  if (!Array.isArray(actions) || actions.length === 0) return bad(`${at}.do`, 'must be a list of at least one action')
  if (actions.length > LIMITS.actionsPerRule) bad(`${at}.do`, `at most ${LIMITS.actionsPerRule} actions`)
  out.actions = actions.map((a, i) => action(a, `${at}.do[${i}]`, options, on === 'command'))
  return out
}

/** A mod's file checked: the mod, or why it can't run. `name` is its folder's name. */
export function parseModFile(name: string, source: string): { mod: UserMod } | { reason: string } {
  if (source.length > LIMITS.fileSize) return { reason: `${MOD_FILE} is larger than ${LIMITS.fileSize / 1024} KB` }
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (error) {
    return { reason: `${MOD_FILE} is not valid JSON (${error instanceof Error ? error.message : String(error)})` }
  }
  try {
    if (!isObject(raw)) return bad(MOD_FILE, 'must be a JSON object')
    onlyKeys(raw, MOD_FILE, ['format', 'description', 'options', 'rules'])
    if (raw.format !== 1) bad('format', 'must be 1')
    const description = text(raw.description, 'description', LIMITS.description)
    if (/[\r\n]/.test(description)) bad('description', 'must be one line')

    const options: Record<string, string | number | boolean> = {}
    if (raw.options !== undefined) {
      if (!isObject(raw.options)) return bad('options', 'must be an object')
      const entries = Object.entries(raw.options)
      if (entries.length > LIMITS.options) bad('options', `at most ${LIMITS.options}`)
      for (const [key, value] of entries) {
        if (!OPTION_KEY.test(key)) bad(`options.${key}`, 'an option name is a letter, then letters, digits or _ (at most 32)')
        if (typeof value === 'string') options[key] = text(value, `options.${key}`)
        else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) options[key] = value
        else bad(`options.${key}`, 'must be text, a number, or true or false')
      }
    }

    const rules = raw.rules
    if (!Array.isArray(rules) || rules.length === 0) return bad('rules', 'must be a list of at least one rule')
    if (rules.length > LIMITS.rules) bad('rules', `at most ${LIMITS.rules} rules`)
    return { mod: { name, description, options, rules: rules.map((r, i) => rule(r, `rules[${i}]`, options)) } }
  } catch (error) {
    if (error instanceof Bad) return { reason: error.message }
    throw error
  }
}

/** One folder in the project's mods folder, as read: its mod.json's text, or why it couldn't be read. */
export type ModFolder = { name: string; text?: string; error?: string }

/** What became of a folder: its mod if it checked out, else why not. */
export type Found = { name: string; mod?: UserMod; reason?: string }

/**
 * Checks every folder, then picks the mods that run: the listed ones that checked out, in the
 * list's order. A `command` word taken by a mod earlier in the list skips the later mod.
 */
export function loadMods(
  folders: readonly ModFolder[],
  list: readonly string[],
  reserved: readonly string[],
): { found: Found[]; running: UserMod[] } {
  const found: Found[] = folders.map(folder => {
    const problem = folderProblem(folder.name, reserved)
    if (problem !== null) return { name: folder.name, reason: problem }
    if (folder.error !== undefined) return { name: folder.name, reason: folder.error }
    if (folder.text === undefined) return { name: folder.name, reason: `no ${MOD_FILE} in the folder` }
    const parsed = parseModFile(folder.name, folder.text)
    return 'mod' in parsed ? { name: folder.name, mod: parsed.mod } : { name: folder.name, reason: parsed.reason }
  })
  found.sort((a, b) => a.name.localeCompare(b.name))

  const running: UserMod[] = []
  const words = new Map<string, string>()
  for (const name of list) {
    const entry = found.find(f => f.name === name)
    if (entry?.mod === undefined) continue
    const clash = entry.mod.rules
      .map(r => r.word)
      .find((word): word is string => word !== undefined && words.has(word))
    if (clash !== undefined) {
      entry.reason = `its command word "${clash}" is already taken by ${words.get(clash) ?? 'another mod'}, earlier in the list`
      delete entry.mod
      continue
    }
    for (const r of entry.mod.rules) if (r.word !== undefined) words.set(r.word, name)
    running.push(entry.mod)
  }
  return { found, running }
}
