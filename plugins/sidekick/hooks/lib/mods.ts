// Sidekick's built-in mods: each feature that can be switched off, running only while its name
// is in the `mods` setting (register.tsx checks `hasMod`). The project's own mods (rule files)
// were set aside in 0.2.0: see old/mods/. Pure helpers: no `$`, no state.
//
// Each built-in also ships as `mods/<name>/mod.json` in the plugin, a copy of its entry here for
// people to read (Sidekick never reads it); `node tools/test.mjs` fails if the two differ.
// This file has no imports, so plain Node can load it for that check.

export type BuiltinMod = {
  readonly name: string
  readonly description: string
  /** A few words for /sidekick config, beside the mod's switch. */
  readonly short: string
  /** The settings in settings.json this mod reads. */
  readonly settings: readonly string[]
}

export const BUILTIN_MODS: readonly BuiltinMod[] = [
  {
    name: 'summaries',
    short: 'turn recaps',
    description: 'Sums up each turn in the pane: what happened, the next step, any problems, and choices as buttons.',
    settings: ['summaryMode', 'summaryModel', 'summaryEffort', 'summaryEvery'],
  },
  {
    name: 'session-log',
    short: 'the session log',
    description: 'Writes a Markdown log of the session to .claude/memory/sessions/, one entry per turn.',
    settings: [],
  },
  {
    name: 'context-reminders',
    short: 'suggest /compact',
    description: 'Suggests /compact when the context window fills past the caution and alert levels.',
    settings: ['cautionPercent', 'alertPercent'],
  },
  {
    name: 'mascot',
    short: 'the mascot',
    description: 'The animated mascot at the top of the pane, and its moods.',
    settings: ['mascot', 'animate'],
  },
  {
    name: 'keep-warm',
    short: 'keep the cache warm',
    description: 'Pings the prompt cache shortly before it lapses while you are away.',
    settings: ['cacheTtl', 'keepWarmMaxIdle'],
  },
]

export const isBuiltin = (name: string): boolean => BUILTIN_MODS.some(mod => mod.name === name)

/** The text of a built-in's shipped `mods/<name>/mod.json`. */
export function modFile(mod: BuiltinMod): string {
  return `${JSON.stringify({ format: 1, builtin: true, description: mod.description, settings: mod.settings }, null, 2)}\n`
}

/** The list with `name` added at the end (on) or taken out (off); unchanged if already so. */
export function withMod(list: readonly string[], name: string, isOn: boolean): string[] {
  if (isOn) return list.includes(name) ? [...list] : [...list, name]
  return list.filter(n => n !== name)
}
