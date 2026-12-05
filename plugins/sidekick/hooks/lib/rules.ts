// Running the project's own mods: which rules an event fires, with their templates filled in.
// modfile.ts has checked every file first. Pure helpers: no `$`, no state.

import type { Action, Conditions, Rule, Trigger, UserMod } from './modfile'

/** What a rule's conditions and templates can see when an event happens. */
export type Facts = {
  /** Main-loop turns so far. */
  turn: number
  /** Context fill in percent; undefined when the engine doesn't know (right after /clear). */
  context: number | undefined
  /** Since the session started, in ms. */
  elapsedMs: number
  model: string
  /** The latest prompt and the latest final answer. */
  prompt: string
  answer: string
  /** The rest of the command line, on the command trigger. */
  args: string
  /** The local hour, 0 to 23. */
  hour: number
}

/** A rule that fires: whose it is, a key that names it, and its actions with the templates filled in. */
export type Firing = { mod: string; key: string; actions: Action[] }

/** Names a rule across reloads: its mod and its place in the file. */
export const ruleKey = (mod: string, index: number): string => `${mod}#${index}`

/** A session's length, as `{{elapsed}}` shows it: "under a minute", "25 min", "1 h 20 min". */
export function elapsedText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  const rest = minutes % 60
  return `${Math.floor(minutes / 60)} h${rest === 0 ? '' : ` ${rest} min`}`
}

/** A text with its `{{...}}` templates filled in (modfile.ts has checked every name is known). */
export function fillTemplates(text: string, facts: Facts, options: Readonly<Record<string, string | number | boolean>>): string {
  return text.replace(/\{\{\s*([^}]*?)\s*\}\}/g, (_, name: string) => {
    if (name.startsWith('option.')) return String(options[name.slice('option.'.length)] ?? '')
    switch (name) {
      case 'turn':
        return String(facts.turn)
      case 'context':
        return facts.context === undefined ? '?' : String(Math.round(facts.context))
      case 'elapsed':
        return elapsedText(facts.elapsedMs)
      case 'model':
        return facts.model
      case 'prompt':
        return facts.prompt.trim().slice(0, 500)
      case 'args':
        return facts.args
      default:
        return ''
    }
  })
}

const contains = (haystack: string, needle: string): boolean => haystack.toLowerCase().includes(needle.toLowerCase())

/** Whether every condition holds; no conditions always hold. */
export function conditionsHold(when: Conditions, facts: Facts): boolean {
  if (when.context !== undefined) {
    if (facts.context === undefined) return false
    if (when.context.above !== undefined && !(facts.context > when.context.above)) return false
    if (when.context.below !== undefined && !(facts.context < when.context.below)) return false
  }
  if (when.turn !== undefined) {
    const { every, from } = when.turn
    if (facts.turn < from || (facts.turn - from) % every !== 0) return false
  }
  if (when.promptContains !== undefined && !contains(facts.prompt, when.promptContains)) return false
  if (when.answerContains !== undefined && !contains(facts.answer, when.answerContains)) return false
  if (when.hours !== undefined) {
    const { from, to } = when.hours
    const isIn = from < to ? facts.hour >= from && facts.hour < to : facts.hour >= from || facts.hour < to
    if (!isIn) return false
  }
  return true
}

/**
 * The rules an event fires, in the order the mods are listed and then the order of each file,
 * with their templates filled in. `word` picks the command rules; `only` limits the firing to
 * those rule keys (the context and every triggers decide which are due themselves).
 */
export function firings(
  mods: readonly UserMod[],
  trigger: Trigger,
  facts: Facts,
  pick: { word?: string; only?: readonly string[] } = {},
): Firing[] {
  const out: Firing[] = []
  for (const mod of mods) {
    mod.rules.forEach((rule: Rule, index) => {
      const key = ruleKey(mod.name, index)
      if (rule.on !== trigger) return
      if (trigger === 'command' && rule.word !== pick.word) return
      if (pick.only !== undefined && !pick.only.includes(key)) return
      if (!conditionsHold(rule.when, facts)) return
      const fill = (text: string): string => fillTemplates(text, facts, mod.options)
      const actions = rule.actions.map((a): Action => {
        switch (a.kind) {
          case 'mood':
            return a
          case 'suggest':
            return { ...a, label: fill(a.label), prompt: fill(a.prompt) }
          default:
            return { ...a, text: fill(a.text) }
        }
      })
      out.push({ mod: mod.name, key, actions })
    })
  }
  return out
}

/**
 * The context trigger: a rule fires once when the fill crosses its `above` going up, and is
 * re-armed when the fill drops back under it. `fired` holds the keys that have fired and not
 * yet re-armed; a compaction clears it.
 */
export function contextCrossings(
  mods: readonly UserMod[],
  percent: number | undefined,
  fired: readonly string[],
): { due: string[]; fired: string[] } {
  const due: string[] = []
  const still = new Set(fired)
  for (const mod of mods) {
    mod.rules.forEach((rule, index) => {
      if (rule.on !== 'context' || rule.above === undefined) return
      const key = ruleKey(mod.name, index)
      if (percent === undefined || percent < rule.above) {
        still.delete(key)
      } else if (!still.has(key)) {
        still.add(key)
        due.push(key)
      }
    })
  }
  return { due, fired: [...still] }
}

/** The every trigger: the rules whose interval has passed since they last fired (or since the mods loaded). */
export function everyDue(mods: readonly UserMod[], now: number, last: Readonly<Record<string, number>>): string[] {
  const due: string[] = []
  for (const mod of mods) {
    mod.rules.forEach((rule, index) => {
      if (rule.on !== 'every' || rule.minutes === undefined) return
      const key = ruleKey(mod.name, index)
      const since = last[key]
      if (since !== undefined && now - since >= rule.minutes * 60_000) due.push(key)
    })
  }
  return due
}

/** The command words the running mods answer, with each mod's name and description, for /sidekick help. */
export function modCommands(mods: readonly UserMod[]): { word: string; mod: string; description: string }[] {
  const out: { word: string; mod: string; description: string }[] = []
  for (const mod of mods) {
    for (const rule of mod.rules) {
      if (rule.word !== undefined && !out.some(c => c.word === rule.word)) out.push({ word: rule.word, mod: mod.name, description: mod.description })
    }
  }
  return out
}
