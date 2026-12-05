// Sidekick's hooks module. Everything that touches `$` or `$.state` lives in
// this file: the engine wants `$` spelled at each call site and every state
// value declared (with literal plugin and key) in the file that uses it.
// Pure helpers live beside it: mascot.ts (sprites), animation.ts (frames),
// summary.ts (the fork's prompt and reply), log.ts (the session log's text), mods.ts (the switches).

import { atom, read, update } from 'claude-code'
import type { Register, RenderChildren } from 'claude-code'

import type { Ask, CacheTtl, CacheWatch, ForkCosts, LogFile, ModChoice, Mood, Owed, Reminder, ReminderLevel, Summary, UpdateCheck } from '../types'
import {
  advance,
  currentSprite,
  currentWait,
  mascotLabel,
  mascotPalette,
  pickerAdvance,
  pickerReset,
  pickerSprite,
  RASTER_KEY,
  setMascot,
  setMood,
} from './lib/animation'
import {
  appendEntry,
  commonTags,
  fileName,
  header,
  LOG_DIR,
  nextNumber,
  noteEntry,
  parseFrontMatter,
  slugify,
  turnEntry,
} from './lib/log'
import type { MetaPatch } from './lib/log'
import { BUSY_RETRY_MS, PING_PROMPT, duration, isIdleTooLong, pickMaxIdleMs, pickTtl, pingDelay } from './lib/keepalive'
import { drawable, enabledNames, loadMascots, mascotNamed, mascotOf, originOf } from './lib/mascots'
import type { Layer } from './lib/mascots'
import { COLUMNS, ROWS, rasterCells, svgSource } from './lib/sprite'
import { DEFAULT_THRESHOLDS, isHigher, levelFor, pickThresholds, reminderText } from './lib/reminder'
import type { Thresholds } from './lib/reminder'
import { LATEST_URL, UPDATE_COMMAND, isNewer, versionOf } from './lib/version'
import { addFork, askPrompt, forkPrompt, parseSummary, shouldSummarize } from './lib/summary'
import type { LogContext } from './lib/summary'
import { BUILTIN_MODS, isBuiltin, withMod } from './lib/mods'
import { MOD_FILE, MOD_FOLDER, loadMods } from './lib/modfile'
import type { Found, ModFolder, Trigger, UserMod } from './lib/modfile'
import { contextCrossings, everyDue, firings, modCommands, ruleKey } from './lib/rules'
import type { Facts, Firing } from './lib/rules'
import {
  DEFAULT_SETTINGS,
  LOCAL_SETTINGS_FILE,
  OLD_SIDEKICK_DIR,
  SETTINGS_FILE,
  SIDEKICK_DIR,
  STATE_FILE,
  joinPath,
  mergeSettings,
  parseObject,
  parseState,
  pickMods,
  REMOVED_MODS,
  savesLocally,
  withKey,
  withLog,
  withSetting,
} from './lib/settings'
import type { Settings } from './lib/settings'

const PANE = 'sidekick'
const TITLE = 'Sidekick'
/** Where the project's own mascots live (see lib/mascots.ts). */
const MASCOT_FOLDER = `${SIDEKICK_DIR}/mascots`
/** Notes shown in the pane; every note is also in the session log. */
/** How long the startup version check waits for the answer. */
const UPDATE_CHECK_MS = 8000
const NOTES_SHOWN = 5
/** Notes shown when the pane is inline above the prompt, where rows are scarce. */
const INLINE_NOTES_SHOWN = 2
/** How long the mascot stays happy after a summary arrives. */
const HAPPY_MS = 2500
/** Most mascots the picker draws; the rest are counted. */
const PICKER_MAX = 20
/** Terminal columns a mascot takes in the picker, and the gap between two. */
const PICKER_CELL = 18
const PICKER_GAP = 2

/** Toasts and notes one project mod may make between two prompts. */
const MOD_SPEAKS_MAX = 10
/** Buttons under Next in all: the fork's choices first, then the mods' suggestions. */
const CHOICES_MAX = 3
/** How often the every trigger looks for rules that are due. */
const EVERY_TICK_MS = 60_000

const NO_COSTS: ForkCosts = { forks: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, last: null }

const enabled = atom({ plugin: 'sidekick', key: 'enabled' } as const, true)
// The mods that are on, in order (the `mods` setting): here so switching one redraws the pane.
const modsOn = atom({ plugin: 'sidekick', key: 'mods' } as const, [...DEFAULT_SETTINGS.mods] as string[], { shape: 'mods-1' })
const mood = atom({ plugin: 'sidekick', key: 'mood' } as const, 'idle' as Mood)
// The mascot chosen in /sidekick config. Only here so a switch redraws the pane: what is
// drawn comes from animation.ts, and the choice is saved in the plugin's `mascot` setting.
const mascotPick = atom({ plugin: 'sidekick', key: 'mascotPick' } as const, '')
// "See them all" in /sidekick config: the pane shows every mascot to pick from.
const picker = atom({ plugin: 'sidekick', key: 'picker' } as const, false)
// /sidekick config: the pane shows the settings instead of the summary.
const configOpen = atom({ plugin: 'sidekick', key: 'config' } as const, false)
// The project's own mods: the buttons their suggest actions put under Next, and which of their
// context rules have fired and not re-armed.
const modChoices = atom({ plugin: 'sidekick', key: 'modChoices' } as const, [] as ModChoice[], { shape: 'modChoices-1' })
const modFired = atom({ plugin: 'sidekick', key: 'modFired' } as const, [] as string[], { shape: 'modFired-1' })
// Bump a tag when that value's shape changes: values stored earlier outlive a reload.
const notes = atom({ plugin: 'sidekick', key: 'notes' } as const, [] as string[], {
  shape: 'notes-1',
})
const summary = atom({ plugin: 'sidekick', key: 'summary' } as const, null as Summary | null, {
  shape: 'summary-3',
})
const isSummarizing = atom({ plugin: 'sidekick', key: 'isSummarizing' } as const, false)
const summaryError = atom({ plugin: 'sidekick', key: 'summaryError' } as const, null as string | null)
const costs = atom({ plugin: 'sidekick', key: 'costs' } as const, NO_COSTS, { shape: 'costs-1' })
const ask = atom({ plugin: 'sidekick', key: 'ask' } as const, null as Ask | null, { shape: 'ask-1' })
const log = atom({ plugin: 'sidekick', key: 'log' } as const, null as LogFile | null, { shape: 'log-1' })
// A turn ended and its summary isn't done: kept in state so a hot reload can't drop it.
const owed = atom({ plugin: 'sidekick', key: 'owed' } as const, null as Owed | null, { shape: 'owed-1' })
const sessionTitle = atom({ plugin: 'sidekick', key: 'sessionTitle' } as const, null as string | null)
// The level whose suggestion was dismissed: no new one until a higher level or the next cycle.
const dismissed = atom({ plugin: 'sidekick', key: 'dismissed' } as const, null as ReminderLevel | null)
const reminder = atom({ plugin: 'sidekick', key: 'reminder' } as const, null as Reminder | null, {
  shape: 'reminder-1',
})

// The version check made when a session starts: what the pane's welcome says.
const updateCheck = atom({ plugin: 'sidekick', key: 'updateCheck' } as const, null as UpdateCheck | null, { shape: 'updateCheck-1' })

// Cache keep-alive: when the cache was last touched, and what pinging has done since.
const NO_WATCH: CacheWatch = { touchedAt: null, activeAt: null, pings: 0, stopped: null }
const cacheWatch = atom({ plugin: 'sidekick', key: 'cacheWatch' } as const, NO_WATCH, { shape: 'cacheWatch-1' })


const HELP = [
  '/sidekick              open the Sidekick pane',
  '/sidekick close        close the pane',
  '/sidekick sleep        put Sidekick to sleep, or wake it',
  '/sidekick ask <q>      ask about the session; the answer shows in the pane',
  '/sidekick note <text>  add a note to the pane and the session log',
  '/sidekick status       show what Sidekick is doing and what summaries cost',
  '/sidekick config       settings in the pane: awake or asleep, the mascot, the mods',
  '/sidekick help         this list',
].join('\n')

/** The help, with the words the project's running mods answer. */
function helpText(): string {
  const added = modCommands(userMods).map(c => `/sidekick ${c.word.padEnd(13)}${c.mod}: ${c.description}`)
  return added.length === 0 ? HELP : `${HELP}\n${added.join('\n')}`
}

/** The mood the mascot shows: asleep whenever Sidekick is off. */
function shownMood(isOn: boolean, current: Mood): Mood {
  return isOn ? current : 'sleeping'
}

const thousands = (n: number): string => n.toLocaleString('en-US')

// Module state, rebuilt by session.start after every reload.
/** The latest main-loop turn's final reply: the fork's prefix doesn't hold it. */
let lastAnswer = ''
/** Main-loop turns finished since the last summary was started; resets on session.start. */
let pendingTurns = 0
/** The user's latest prompt, for the lite digest. */
let lastPrompt = ''
/** Starts a summary of the latest turn; set by session.start. */
let summarize: (() => Promise<void>) | undefined
/** Counts asks, so an answer that arrives after a newer question is dropped. */
let askSeq = 0
/**
 * Whether Sidekick's tab was the one shown when the latest prompt was sent. The
 * built-in Diff tab takes the pane over when files change; if Sidekick was in
 * front before the turn and isn't after it, the turn's end puts it back.
 */
let wasShown = false
/** Reads the mascot folders into the registry; set by session.start. */
let reloadMascots: (() => Promise<void>) | undefined
/** Mascot files the last reload skipped, with why, and the folders it looked in. */
let skippedMascots: string[] = []
let mascotFolders: string[] = []
/** True from a main-loop turn's start to its end: its own requests keep the cache warm. */
let isMainTurnRunning = false
/** Counts keep-alive timers, so a reload or a newer turn retires the one waiting. */
let keepRun = 0
/** (Re)starts the keep-alive timer from the cache's last touch; set by session.start. */
let armKeepWarm: (() => Promise<void>) | undefined
/** Records that the cache was just read or written; set by session.start. */
let touchCache: (() => Promise<void>) | undefined
/** Context-fill thresholds for reminders; set by session.start. */
let thresholds: Thresholds = DEFAULT_THRESHOLDS
/** Checks the context fill after a turn; set by session.start. */
let checkContext: (() => Promise<void>) | undefined
/** Puts a plain /compact in the prompt box (Compact now); set by session.start. */
let prepareCompact: (() => Promise<void>) | undefined
/**
 * Appends an entry to the session log, creating the file (named from the
 * session title, else `nameHint`) on the first entry; set by session.start.
 */
let appendLog: ((entry: string, nameHint: string, patch?: MetaPatch) => Promise<LogFile | null>) | undefined
/** Whether the picker is showing, and which run of its timer is current; set by session.start. */
let pickerOn = false
let pickerRun = 0
/** Starts the picker's frame timer (one run at a time); set by session.start. */
let startPicker: (() => void) | undefined
/** Closes the picker and stops its timer; set by session.start. */
let closePicker: (() => Promise<void>) | undefined
/** Switches the mascot and saves it; resolves to savedWhere's note. Set by session.start. */
let switchMascot: ((name: string) => Promise<string>) | undefined
/** Switches a mod on or off and saves the list; resolves to savedWhere's note. Set by session.start. */
let switchMod: ((name: string, isOn: boolean) => Promise<string>) | undefined
/** Wakes Sidekick or puts it to sleep, remembered in state.json; set by session.start. */
let setAwake: ((isOn: boolean) => Promise<void>) | undefined
/** The project's own mods: every folder as checked, and the ones that run (switched on and fine). */
let foundMods: Found[] = []
let userMods: UserMod[] = []
/** Reads the project's mods folder again and picks the mods that run; set by session.start. */
let reloadUserMods: (() => Promise<void>) | undefined
/** Runs the project's mods' rules for an event; set by session.start. */
let runRules: ((trigger: Trigger, pick?: { word?: string; args?: string; only?: string[] }) => Promise<void>) | undefined
/** Resolves once session.start has read the project's mods; isLoadingMods is true until then. */
let modsLoaded: Promise<void> = Promise.resolve()
let isLoadingMods = false
/** How long a /sidekick word waits for the mods to load, at a start or a reload. */
const MODS_WAIT_MS = 3000
/** Toasts and notes each project mod has made since the latest prompt (at most MOD_SPEAKS_MAX). */
let modSpeaks = new Map<string, number>()
/** Rule actions that failed and were noted, so each is noted once a session. */
let modFailures = new Set<string>()
/** A mod set the mood: it lasts until the next turn ends. */
let isModMood = false
/** When each every rule last fired (or its mod loaded), and which run of the timer is current. */
let everyLast: Record<string, number> = {}
let everyRun = 0
/** The mods that are on, in the order they run (the `mods` setting); set by applySettings and /sidekick config. */
let modList: readonly string[] = DEFAULT_SETTINGS.mods
const hasMod = (name: string): boolean => modList.includes(name)
/** Counts mascot-animation timers, so switching the mascot mod off (or a new start) retires the running one. */
let animRun = 0
let isAnimating = false
/** Starts or stops what the mods' switches govern (the mascot's and the keep-alive's timers); set by session.start. */
let syncMods: (() => Promise<void>) | undefined
/** The mascot the setting names; resolved once the folders are read. */
let wantedMascot: string = DEFAULT_SETTINGS.mascot

// The settings, from <project>/.claude/plugins/sidekick/settings.json (SETTINGS_FILE) with
// settings.local.json (LOCAL_SETTINGS_FILE) on top, read by session.start (so again on every hot
// reload). The defaults stand until then.
/** Whether a settings.local.json was read at the last start: /sidekick status says so. */
let hasLocalSettings = false
/**
 * Saves one setting where it will still apply next session: the local file if it sets that key,
 * else the shared one. Resolves to the file written; set by session.start.
 */
let saveSetting: ((key: string, value: unknown) => Promise<string>) | undefined
let autoOpen = true
let animate = true
/** Look for a newer version at startup (one plain request to the public repo). */
let checkForUpdates = true
let lowEffort = false
/** 'lite': a small model summarizes from a digest of the turn, with no cache read and no history. */
let isLite = false
let liteModel: string = DEFAULT_SETTINGS.summaryModel
/** Summarize every Nth main-loop turn: each fork reads the whole context, so long sessions save by skipping. */
let every = 1
/** The keep-warm mod: ping the cache shortly before it would lapse while the person is away. */
let keepWarm = false
let cacheTtl: CacheTtl = pickTtl(undefined)
let maxIdleMs = pickMaxIdleMs(undefined)
/**
 * A request, not a grant: the dock clamps to 24..45% of the terminal, and a
 * width the person dragged it to wins.
 */
let width: number = DEFAULT_SETTINGS.width

/** Takes a new list of mods and what follows from it at once; syncMods does the rest. */
function setMods(list: readonly string[]): void {
  modList = list
  keepWarm = hasMod('keep-warm')
}

/** Saves a setting; empty when it went to settings.json, else where it went or why it didn't. */
async function savedWhere(key: string, value: unknown): Promise<string> {
  if (saveSetting === undefined) return 'Not saved: Sidekick is still starting.'
  try {
    const path = await saveSetting(key, value)
    return path.endsWith('settings.local.json') ? 'Saved in settings.local.json, which sets it.' : ''
  } catch (error) {
    return `Not saved (${String(error)}): it lasts until the plugin reloads.`
  }
}

/** Takes the settings file's values; a missing or odd value keeps its default (DEFAULT_SETTINGS). */
function applySettings(s: Settings): void {
  setMods(pickMods(s))
  autoOpen = s.autoOpen !== false
  animate = s.animate !== false
  checkForUpdates = s.checkForUpdates !== false
  wantedMascot = typeof s.mascot === 'string' && s.mascot !== '' ? s.mascot : DEFAULT_SETTINGS.mascot
  lowEffort = s.summaryEffort === 'low'
  isLite = s.summaryMode === 'lite'
  liteModel = typeof s.summaryModel === 'string' && s.summaryModel !== '' ? s.summaryModel : DEFAULT_SETTINGS.summaryModel
  every = Number.isInteger(s.summaryEvery) && Number(s.summaryEvery) > 1 ? Number(s.summaryEvery) : 1
  cacheTtl = pickTtl(s.cacheTtl)
  maxIdleMs = pickMaxIdleMs(s.keepWarmMaxIdle)
  width = Number.isInteger(s.width) && Number(s.width) > 0 ? Number(s.width) : DEFAULT_SETTINGS.width
  thresholds = pickThresholds(s)
}

export const register: Register = on => {
  // The mascots and the settings file are read in session.start; until then, the default.
  setMascot(wantedMascot)

  // Runs at session start and again after every hot reload: $.state survives
  // a reload; module variables and timers start over.
  on('session.start', async ($, e, next) => {
    // /sidekick answers as soon as it's registered, before this hook has read the project's mods:
    // a mod's word waits for them (see the command hook's default case).
    let markModsLoaded: () => void = () => undefined
    modsLoaded = new Promise<void>(resolve => {
      markModsLoaded = resolve
    })
    isLoadingMods = true
    void modsLoaded.then(() => {
      isLoadingMods = false
    })
    await $.command.register({
      name: 'sidekick',
      description: 'Talk to Sidekick: open the pane, ask, take a note, change its settings',
      argumentHint: '[close|sleep|ask <question>|note <text>|status|config|help]',
      // A note can be taken while a turn runs.
      immediate: true,
    })

    // Everything Sidekick keeps is in this project's .claude/plugins/sidekick/: nothing outside it.
    const root = await $.session.root()
    const settingsPath = joinPath(root, SETTINGS_FILE)
    const localPath = joinPath(root, LOCAL_SETTINGS_FILE)
    const statePath = joinPath(root, STATE_FILE)
    const readText = async (path: string): Promise<string | undefined> => {
      try {
        return (await $.fs.exists(path)) ? await $.fs.read(path) : undefined
      } catch {
        return undefined // unreadable: as if it weren't there
      }
    }
    const localText = await readText(localPath)
    hasLocalSettings = localText !== undefined
    applySettings(mergeSettings(parseObject(await readText(settingsPath)), parseObject(localText)))
    saveSetting = async (key, value) => {
      const local = await readText(localPath)
      const path = savesLocally(local, key) ? localPath : settingsPath
      const now = path === localPath ? local : await readText(path)
      await $.fs.write(path, withSetting(now, key, value))
      return path
    }

    // The every trigger: one timer for all the rules, looking each minute for those due.
    const startEvery = (): void => {
      const run = ++everyRun
      if (Object.keys(everyLast).length === 0) return
      const tick = (): void => {
        if (run !== everyRun) return
        $.clock.after(EVERY_TICK_MS, tick)
        void (async () => {
          // Never during a turn: what falls due then fires at the first look after it.
          if (isMainTurnRunning || !(await read($, enabled))) return
          const now = await $.clock.now()
          const due = everyDue(userMods, now, everyLast)
          if (due.length === 0) return
          for (const key of due) everyLast[key] = now
          await runRules?.('every', { only: due })
        })().catch(() => undefined)
      }
      $.clock.after(EVERY_TICK_MS, tick)
    }

    // The project's own mods: each folder in .claude/plugins/sidekick/mods/ is read and checked;
    // the switched-on ones that pass run, in the list's order. /sidekick config reads them again.
    reloadUserMods = async () => {
      const folders: ModFolder[] = []
      try {
        const dir = joinPath(await $.session.root(), MOD_FOLDER)
        if (await $.fs.exists(dir)) {
          for (const entry of await $.fs.list(dir)) {
            if (entry.kind !== 'dir') continue
            const file = joinPath(joinPath(dir, entry.name), MOD_FILE)
            try {
              folders.push((await $.fs.exists(file)) ? { name: entry.name, text: await $.fs.read(file) } : { name: entry.name })
            } catch (error) {
              folders.push({ name: entry.name, error: `couldn't read ${MOD_FILE} (${String(error)})` })
            }
          }
        }
      } catch {
        // The folder can't be read: none of the project's mods run, and the settings list none.
      }
      const loaded = loadMods(folders, modList, [...BUILTIN_MODS.map(mod => mod.name), ...REMOVED_MODS])
      foundMods = loaded.found
      userMods = loaded.running
      // The every rules count from now; a rule that was already running keeps its clock.
      const now = await $.clock.now()
      const last: Record<string, number> = {}
      for (const mod of userMods) {
        mod.rules.forEach((rule, index) => {
          const key = ruleKey(mod.name, index)
          if (rule.on === 'every') last[key] = everyLast[key] ?? now
        })
      }
      everyLast = last
      startEvery()
    }

    // One rule's actions, in order. One that fails is noted once, and the rest of that rule
    // is skipped; other rules carry on.
    const runFiring = async (firing: Firing): Promise<void> => {
      const { mod } = firing
      const maySpeak = (): boolean => {
        const count = modSpeaks.get(mod) ?? 0
        if (count >= MOD_SPEAKS_MAX) return false
        modSpeaks.set(mod, count + 1)
        return true
      }
      for (const action of firing.actions) {
        try {
          switch (action.kind) {
            case 'toast':
              if (maySpeak()) $.ui.toast(action.text)
              break
            case 'status':
              $.ui.status(action.text)
              break
            case 'note': {
              if (!maySpeak()) break
              const note = `${mod}: ${action.text}`
              await update($, notes, list => [...list, note])
              break
            }
            case 'mood': {
              // Only with a mascot to show it.
              if (!hasMod('mascot')) break
              const wanted = action.mood
              await update($, mood, () => wanted)
              setMood(shownMood(await read($, enabled), wanted))
              isModMood = true
              break
            }
            case 'suggest': {
              const choice: ModChoice = { mod, label: action.label, prompt: action.prompt }
              await update($, modChoices, list =>
                list.some(c => c.label === choice.label) ? list : [...list, choice].slice(-CHOICES_MAX),
              )
              break
            }
            case 'fill': {
              // Into an empty prompt box only, and never sent: the person presses Enter.
              const box = await $.prompt.read()
              if (box.text.trim() !== '') {
                $.ui.toast(`${mod} has something for the prompt box, but your draft is there.`)
                break
              }
              const result = await $.prompt.fill({ text: action.text, mode: 'replace' })
              if (!result.isFilled) throw new Error(result.refusal === 'dialog' ? 'a dialog is open' : 'the prompt box refused it')
              break
            }
            case 'write': {
              // Only into the mod's own folder: modfile.ts allows a bare file name, never mod.json.
              const path = joinPath(joinPath(joinPath(await $.session.root(), MOD_FOLDER), mod), action.file)
              const before = action.mode === 'append' && (await $.fs.exists(path)) ? await $.fs.read(path) : ''
              await $.fs.write(path, `${before}${action.text}\n`)
              break
            }
          }
        } catch (error) {
          const key = `${firing.key}:${action.kind}`
          if (!modFailures.has(key)) {
            modFailures.add(key)
            const note = `${mod}: its ${action.kind} action failed (${error instanceof Error ? error.message : String(error)})`
            await update($, notes, list => [...list, note]).catch(() => undefined)
          }
          return
        }
      }
    }

    runRules = async (trigger, pick = {}) => {
      if (!(await read($, enabled))) return
      if (!userMods.some(mod => mod.rules.some(rule => rule.on === trigger))) return
      const usage = await $.session.usage()
      const now = await $.clock.now()
      const facts: Facts = {
        turn: await $.session.turns(),
        context: usage.context.percent,
        elapsedMs: now - usage.startedAt,
        model: await $.session.model(),
        prompt: lastPrompt,
        answer: lastAnswer,
        args: pick.args ?? '',
        hour: new Date(now).getHours(),
      }
      let only = pick.only
      if (trigger === 'context') {
        const crossed = contextCrossings(userMods, facts.context, await read($, modFired))
        await update($, modFired, () => crossed.fired)
        if (crossed.due.length === 0) return
        only = crossed.due
      }
      const fired = firings(userMods, trigger, facts, only === undefined ? { word: pick.word ?? '' } : { word: pick.word ?? '', only })
      for (const firing of fired) await runFiring(firing)
    }

    modSpeaks = new Map()
    modFailures = new Set()
    await reloadUserMods()
    markModsLoaded()

    // The mascot folders: shipped, then this project's. Files are untrusted, so each is
    // checked and a bad one is skipped with a reason.
    reloadMascots = async () => {
      const folders: { origin: Layer['origin']; dir: string }[] = []
      try {
        folders.push({ origin: 'shipped', dir: joinPath($.plugin.root, 'mascots') })
      } catch {
        // No plugin folder to read: only the project's mascots load, and the pane has its blob to fall back on.
      }
      folders.push({ origin: 'project', dir: joinPath(await $.session.root(), MASCOT_FOLDER) })

      const layers: Layer[] = []
      const problems: string[] = []
      for (const { origin, dir } of folders) {
        const files: { name: string; text: string }[] = []
        try {
          if (await $.fs.exists(dir)) {
            for (const entry of await $.fs.list(dir)) {
              if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
              try {
                files.push({ name: entry.name, text: await $.fs.read(joinPath(dir, entry.name)) })
              } catch (error) {
                problems.push(`${origin}/${entry.name}: couldn't read it (${String(error)})`)
              }
            }
          }
        } catch (error) {
          problems.push(`${origin} folder: couldn't read it (${String(error)})`) // the others still load
        }
        layers.push({ origin, files })
      }
      mascotFolders = folders.map(f => `${f.origin}: ${f.dir}`)
      skippedMascots = [...problems, ...loadMascots(layers)]
      setMascot(mascotNamed(wantedMascot))
      await update($, mascotPick, () => enabledNames().join(',')) // redraws the pane
    }
    await reloadMascots()

    let stateText: string | undefined
    try {
      stateText = (await $.fs.exists(statePath)) ? await $.fs.read(statePath) : undefined
    } catch {
      stateText = undefined
    }
    const saved = parseState(stateText)
    const isOn = saved.enabled
    await update($, enabled, () => isOn)
    // A summary cut short by a reload left these behind.
    await update($, isSummarizing, () => false)
    await update($, mood, current => (current === 'thinking' || current === 'happy' ? 'idle' : current))
    await update($, ask, current =>
      current !== null && current.answer === null && current.error === null
        ? { ...current, error: 'interrupted by a reload' }
        : current,
    )
    setMood(shownMood(isOn, await read($, mood)))

    // A resumed session keeps writing to the log it started (state is empty
    // in a new process; after a hot reload it still holds the file).
    const sessionId = await $.session.id()
    const startedAt = await $.clock.now()
    const current = await read($, log)
    if (current === null || !(await $.fs.exists(current.path))) {
      const earlier = saved.logs[sessionId]
      if (earlier !== undefined && (await $.fs.exists(earlier.path))) {
        await update($, log, () => earlier)
      }
    }

    // One write at a time, in order: each is a read and a rewrite of the file.
    let writing: Promise<unknown> = Promise.resolve()
    appendLog = (entry, nameHint, patch = {}) => {
      // The session-log mod is off: nothing is written, and nothing is wrong.
      if (!hasMod('session-log')) return Promise.resolve(null)
      const run = writing.then(async () => {
        let file = await read($, log)
        if (file !== null && !(await $.fs.exists(file.path))) {
          // Moved or deleted meanwhile: state.json may know where it is now (a moved folder).
          file = null
          try {
            const known = (await $.fs.exists(statePath)) ? parseState(await $.fs.read(statePath)).logs[sessionId] : undefined
            if (known !== undefined && (await $.fs.exists(known.path))) file = known
          } catch {
            // Not known: a new log.
          }
          const found = file
          await update($, log, () => found)
        }
        if (file === null) {
          const dir = joinPath(await $.session.root(), LOG_DIR)
          const names = (await $.fs.exists(dir))
            ? (await $.fs.list(dir)).filter(entry => entry.kind === 'file').map(entry => entry.name)
            : []
          const number = nextNumber(names)
          const slug = slugify((await read($, sessionTitle)) ?? nameHint)
          const created: LogFile = { path: joinPath(dir, fileName(number, slug)), number, slug }
          const model = await $.session.model()
          await $.fs.write(created.path, header({ number, slug, startedAt, model, sessionId }))
          await update($, log, () => created)
          // Remembered so a resumed session keeps writing to it.
          try {
            const now = (await $.fs.exists(statePath)) ? await $.fs.read(statePath) : undefined
            await $.fs.write(statePath, withLog(now, sessionId, created))
          } catch {
            // Not remembered: a resumed session starts a new log.
          }
          file = created
        }
        const text = await $.fs.read(file.path)
        await $.fs.write(file.path, appendEntry(text, entry, patch, await $.clock.now()))
        return file
      })
      writing = run.catch(() => undefined)
      return run
    }

    // Until 0.2.2 Sidekick kept its files in .claude/sidekick/. Moving them is the person's call
    // (they may be committed), so a project that still has only the old folder is told, once a session.
    if ((await $.session.turns()) === 0) {
      try {
        if ((await $.fs.exists(joinPath(root, OLD_SIDEKICK_DIR))) && !(await $.fs.exists(joinPath(root, SIDEKICK_DIR)))) {
          $.ui.toast(`Sidekick's folder is now ${SIDEKICK_DIR}/: move ${OLD_SIDEKICK_DIR}/ there to keep its settings and logs.`)
        }
      } catch {
        // Can't tell: say nothing.
      }
    }

    // A reminder from before a reload stands; a new session starts clean.
    if ((await $.session.turns()) === 0) await update($, reminder, () => null)

    // The mascot's frames, while the mascot mod is on and `animate` is set. One timer at a
    // time: animRun retires the running one when the mod is switched off.
    animRun++
    isAnimating = false
    const startAnimation = (): void => {
      const run = ++animRun
      isAnimating = true
      const tick = (): void => {
        if (run !== animRun) return
        const { sprite, waitMs } = advance()
        if (sprite !== undefined) {
          // Denied while no Raster is mounted (pane closed, or not a terminal).
          void $.ui.blit({
            requestId: PANE,
            key: RASTER_KEY,
            cells: rasterCells(sprite, mascotPalette()),
            columns: COLUMNS,
            rows: ROWS,
          })
        }
        $.clock.after(waitMs, tick)
      }
      $.clock.after(currentWait(), tick)
    }

    // The picker: one timer for every mascot in the grid, each blitted to its own Raster.
    startPicker = () => {
      const run = ++pickerRun
      pickerReset()
      const tick = (): void => {
        if (!pickerOn || run !== pickerRun) return // closed, or a newer run took over
        void (async () => {
          try {
            const shown = shownMood(await read($, enabled), await read($, mood))
            const { frames, waitMs } = pickerAdvance(enabledNames().slice(0, PICKER_MAX), shown, await $.clock.now())
            for (const { name, sprite } of frames) {
              // Denied while no Raster is mounted (pane closed, or not a terminal).
              void $.ui.blit({ requestId: PANE, key: `pick-${name}`, cells: rasterCells(sprite, drawable(name).palette), columns: COLUMNS, rows: ROWS })
            }
            $.clock.after(animate ? waitMs : 1000, tick)
          } catch {
            $.clock.after(1000, tick)
          }
        })()
      }
      tick()
    }
    pickerOn = await read($, picker)
    if (pickerOn) startPicker()
    closePicker = async () => {
      pickerOn = false
      pickerRun++ // stops the picker's timer
      pickerReset()
      await update($, picker, () => false)
    }

    // What /sidekick config's clicks (and /sidekick sleep) change. Each holds for the session
    // at once; saving it is the second step, and says so when it can't.
    switchMascot = async name => {
      wantedMascot = name
      setMascot(name)
      await closePicker?.()
      await update($, mascotPick, () => name) // redraws the pane
      return savedWhere('mascot', name)
    }
    switchMod = async (name, isOn) => {
      if (hasMod(name) === isOn) return ''
      const list = withMod(modList, name, isOn)
      // Switched on mid-session, the keep-alive starts from the next turn's end, not from an old touch.
      if (isOn && name === 'keep-warm') await update($, cacheWatch, () => NO_WATCH)
      setMods(list)
      await reloadUserMods?.() // the project's mods that run follow the list
      await syncMods?.()
      return savedWhere('mods', list)
    }
    setAwake = async isOn => {
      await update($, enabled, () => isOn)
      // Remembered in the project's state file, for the next session.
      try {
        const now = (await $.fs.exists(statePath)) ? await $.fs.read(statePath) : undefined
        await $.fs.write(statePath, withKey(now, 'enabled', isOn))
      } catch {
        // Not remembered: it holds for this session.
      }
      setMood(shownMood(isOn, await read($, mood)))
    }

    const showMood = async (asked: Mood): Promise<void> => {
      // A standing reminder keeps the mascot uneasy whenever it would be idle.
      const due = await read($, reminder)
      const wanted: Mood =
        asked === 'idle' && due !== null ? (due.level === 'alert' ? 'alarmed' : 'worried') : asked
      await update($, mood, () => wanted)
      setMood(shownMood(await read($, enabled), wanted))
    }

    // After each turn: announce a threshold once per compaction cycle.
    checkContext = async () => {
      const percent = (await $.session.usage()).context.percent
      const level = levelFor(percent, thresholds)
      const current = await read($, reminder)
      if (level === null || percent === undefined) {
        // /clear or a compaction elsewhere brought the fill back under: a new cycle.
        await update($, dismissed, () => null)
        if (current !== null) {
          await update($, reminder, () => null)
          await showMood('idle')
        }
        return
      }
      const shown = Math.round(percent)
      // What is already showing, or was dismissed, is not announced again; only a higher level is.
      if (isHigher(level, current?.level ?? (await read($, dismissed)))) {
        await update($, dismissed, () => null)
        await update($, reminder, () => ({ level, percent: shown, note: null }))
        await showMood(level === 'alert' ? 'alarmed' : 'worried')
        $.ui.toast(reminderText(level, shown))
        appendLog?.(noteEntry(reminderText(level, shown), await $.clock.now()), 'context reminder').catch(
          (error: unknown) => {
            $.ui.toast(`Sidekick couldn't write the session log: ${String(error)}`)
          },
        )
      } else if (current !== null) {
        await update($, reminder, c => (c === null ? c : { ...c, percent: shown }))
      }
    }

    // What the fork is told about the log so far: its summary and open items,
    // and the tags earlier logs use (read once a session). Never blocks a summary.
    let vocabulary: string[] | undefined
    const logContext = async (): Promise<LogContext> => {
      try {
        const file = await read($, log)
        const current =
          file !== null && (await $.fs.exists(file.path)) ? parseFrontMatter(await $.fs.read(file.path)) : null
        if (vocabulary === undefined) {
          const dir = joinPath(await $.session.root(), LOG_DIR)
          const texts: string[] = []
          if (await $.fs.exists(dir)) {
            for (const item of await $.fs.list(dir)) {
              if (item.kind === 'file' && item.name.endsWith('.md')) texts.push(await $.fs.read(joinPath(dir, item.name)))
            }
          }
          vocabulary = commonTags(texts)
        }
        return { summary: current?.meta.summary ?? '', open: current?.meta.open ?? [], tags: vocabulary }
      } catch {
        return { summary: '', open: [], tags: [] }
      }
    }

    // Compact now: puts a plain /compact in the prompt box for the person to send.
    // Never fills over a draft.
    prepareCompact = async () => {
      const box = await $.prompt.read()
      const text = box.text.trim()
      if (text !== '' && !text.startsWith('/compact')) {
        $.ui.toast('The prompt box has text in it: clear it, then press Compact now again.')
        return
      }
      const result = await $.prompt.fill({ text: '/compact', mode: 'replace' })
      if (!result.isFilled) {
        $.ui.toast(
          result.refusal === 'dialog'
            ? "Can't fill the prompt while a dialog is open."
            : "Couldn't put /compact in the prompt box.",
        )
      }
    }

    // One fork per turn, never two at once: a turn that ends while a fork
    // runs is summarized right after it, from the newest reply.
    let isForking = false
    let coveredTurns = 0
    let isBehind = false

    const forkOnce = async (): Promise<void> => {
      const answer = lastAnswer
      await update($, isSummarizing, () => true)
      await showMood('thinking')

      const started = await $.clock.now()
      // Until the log has a name, the first summary also names the session.
      const wantName = (await read($, log)) === null && (await read($, sessionTitle)) === null
      const covers = Math.max(1, coveredTurns)
      coveredTurns = 0
      const known = await logContext()
      const prompt = forkPrompt(answer, wantName, covers, undefined, known)
      const result = isLite
        ? await $.model.complete({
            model: liteModel,
            prompt: forkPrompt(answer, wantName, covers, lastPrompt, known),
            maxTokens: 800,
          })
        : await $.model.fork(lowEffort ? { prompt, effort: 'low' } : { prompt })
      const ms = (await $.clock.now()) - started

      await update($, isSummarizing, () => false)

      if ('usage' in result) {
        const { usage, effort } = result
        if (!isLite) await touchCache?.()
        await update($, costs, c => addFork(c, usage, effort, ms))
      }

      const parsed = result.isAnswered ? parseSummary(result.text) : undefined
      if (parsed === undefined) {
        const why = result.isAnswered
          ? result.text.trim() === ''
            ? 'the reply was empty'
            : 'the reply ignored the format'
          : result.reason === 'nothing-to-fork'
            ? 'nothing to summarize yet'
            : result.reason === 'api-error'
              ? `API error${result.status === null ? '' : ` ${result.status}`}`
              : result.reason
        await update($, summaryError, () => why)
        await showMood('idle')
        return
      }

      const turn = await $.session.turns()
      const at = await $.clock.now()
      const { name, overview, tags, files, commits, open, ...fields } = parsed
      // `fields` holds did, next and log, plus choices and problems when the reply had any.
      const done: Summary = { turn, ...fields, at }
      const patch: MetaPatch = { turn }
      if (overview !== undefined) patch.summary = overview
      if (tags !== undefined) patch.tags = tags
      if (files !== undefined) patch.files = files
      if (commits !== undefined) patch.commits = commits
      if (open !== undefined) patch.open = open
      await update($, summary, () => done)
      await update($, summaryError, () => null)
      appendLog?.(turnEntry(done), name ?? done.did, patch).catch((error: unknown) => {
        $.ui.toast(`Sidekick couldn't write the session log: ${String(error)}`)
      })
      await showMood('happy')
      $.clock.after(HAPPY_MS, () => {
        void (async () => {
          if ((await read($, mood)) === 'happy') await showMood('idle')
        })()
      })
    }

    summarize = async () => {
      coveredTurns = pendingTurns
      pendingTurns = 0
      if (isForking) {
        isBehind = true
        return
      }
      isForking = true
      try {
        do {
          isBehind = false
          const taken = await read($, owed)
          await forkOnce()
          // Done (summary or error shown): clear it unless a newer turn is owed meanwhile.
          if (taken !== null) await update($, owed, c => (c !== null && c.turn === taken.turn ? null : c))
        } while (isBehind)
      } finally {
        isForking = false
      }
    }

    // Cache keep-alive. One timer at a time (keepRun retires the old one); each tick pings the
    // cache with a tiny fork if it is due, and re-arms. The person's turn, a summary fork or an ask
    // all read the cache themselves, so they push the next ping back (touchCache).
    touchCache = async () => {
      if (!keepWarm) return
      const now = await $.clock.now()
      await update($, cacheWatch, w => ({ ...w, touchedAt: now }))
    }
    armKeepWarm = async () => {
      if (!keepWarm) return
      const run = ++keepRun
      const w = await read($, cacheWatch)
      if (w.touchedAt === null || w.stopped !== null) return
      const wait = pingDelay(w.touchedAt, await $.clock.now(), cacheTtl)
      $.clock.after(wait, () => void keepWarmTick(run).catch(() => undefined))
    }
    const keepWarmTick = async (run: number): Promise<void> => {
      if (run !== keepRun || !(await read($, enabled))) return
      const w = await read($, cacheWatch)
      if (w.touchedAt === null || w.activeAt === null || w.stopped !== null) return
      let now = await $.clock.now()
      if (isIdleTooLong(w.activeAt, now, maxIdleMs)) {
        await update($, cacheWatch, c => ({ ...c, stopped: 'idle' }))
        return
      }
      // A turn or a summary is using the cache right now: look again soon, from the new touch.
      if (isMainTurnRunning || isForking) {
        $.clock.after(BUSY_RETRY_MS, () => void keepWarmTick(run).catch(() => undefined))
        return
      }
      // Not due yet (something touched the cache since this timer was set): wait out the rest.
      const due = pingDelay(w.touchedAt, now, cacheTtl)
      if (due > 0) {
        $.clock.after(due, () => void keepWarmTick(run).catch(() => undefined))
        return
      }
      const result = await $.model.fork({ prompt: PING_PROMPT })
      if (run !== keepRun) return
      now = await $.clock.now()
      if (result.isAnswered) {
        await update($, cacheWatch, c => ({ ...c, touchedAt: now, pings: c.pings + 1 }))
        await armKeepWarm?.()
      } else {
        const why =
          result.reason === 'api-error'
            ? `API error${result.status === null ? '' : ` ${result.status}`}`
            : result.reason
        await update($, cacheWatch, c => ({ ...c, stopped: why }))
      }
    }
    // What each mod's switch starts or stops. Runs now, and again whenever /sidekick mod
    // changes the list; a mod that is already in the wanted state is left alone.
    syncMods = async () => {
      await update($, modsOn, () => [...modList]) // redraws the pane
      if (animate && hasMod('mascot')) {
        if (!isAnimating) startAnimation()
      } else {
        animRun++ // retires the timer
        isAnimating = false
      }
      if (!hasMod('mascot') && pickerOn) await closePicker?.()
      if (!hasMod('context-reminders') && (await read($, reminder)) !== null) {
        await update($, reminder, () => null)
        await update($, dismissed, () => null)
        await showMood('idle')
      }
      // After a reload the state remembers the last touch: pick the timer up where it was.
      if (keepWarm) void armKeepWarm?.().catch(() => undefined)
      else keepRun++ // retires a waiting ping
    }
    await syncMods()

    $.clock.after(0, () => void runRules?.('session.start').catch(() => undefined))

    // A reload can land right as a turn ends, taking the summary's timer with it:
    // finish whatever the last module left owed.
    const pending = await read($, owed)
    if (pending !== null && (await read($, enabled)) && (hasMod('summaries') || hasMod('session-log'))) {
      lastAnswer = pending.answer
      pendingTurns = pending.covers
      $.clock.after(0, () => void summarize?.())
    }

    // The welcome: which version runs, and whether a newer one is out. One plain request (nothing
    // about the person or the project goes in it), started on a timer so it never holds the hook.
    // A hot reload that finds an answer already in state doesn't ask again.
    $.clock.after(0, () => void (async () => {
      let running: string | null = null
      try {
        running = versionOf(await $.fs.read(joinPath($.plugin.root, '.claude-plugin/plugin.json')))
      } catch {
        running = null
      }
      const before = await read($, updateCheck)
      if (before !== null && before.running === running && (before.status === 'current' || before.status === 'available')) return
      if (!checkForUpdates || running === null) {
        await update($, updateCheck, (): UpdateCheck => ({ status: 'off', running, latest: null }))
        return
      }
      await update($, updateCheck, (): UpdateCheck => ({ status: 'checking', running, latest: null }))
      let result: UpdateCheck = { status: 'failed', running, latest: null }
      try {
        const reply = await $.http.fetch(LATEST_URL, { timeoutMs: UPDATE_CHECK_MS })
        const latest = reply.ok ? versionOf(reply.text) : null
        if (latest !== null) result = { status: isNewer(latest, running) ? 'available' : 'current', running, latest }
      } catch {
        // Offline, refused by a policy, or slow: the welcome says it couldn't check.
      }
      await update($, updateCheck, () => result)
      // Up to date: the mascot is happy until the first turn changes its mood.
      if (result.status === 'current' && (await read($, mood)) === 'idle') {
        await update($, mood, () => 'happy')
        setMood(shownMood(await read($, enabled), 'happy'))
      }
    })().catch(() => undefined))

    // Unasked, the pane only seats from 144 columns; below that it waits. With nothing
    // drawing yet (a -p run, a remote session before a page joins) it waits for session.attach.
    if (autoOpen && (await $.session.surfaces()).length > 0) void $.ui.open({ id: PANE, title: TITLE, columns: width })

    return next(e)
  })

  // A surface joined a session that had none: the open session.start held back.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    if (autoOpen && !(await $.ui.panes()).some(pane => pane.id === PANE)) {
      void $.ui.open({ id: PANE, title: TITLE, columns: width })
    }
    return result
  }).catch(($, e, next) => next(e))

  // The session's title (set by /rename, or carried by a resume) names the log.
  // Both only read; a hook that fails passes the event on unchanged.
  on('classic.SessionStart', async ($, e, next) => {
    const title = e.session_title
    if (title !== undefined && title !== '') await update($, sessionTitle, () => title)
    return next(e)
  }).catch(($, e, next) => next(e))
  on('classic.UserPromptSubmit', async ($, e, next) => {
    if (typeof e.prompt === 'string') lastPrompt = e.prompt
    // A new prompt: the mods' suggestions go, and each mod may speak again.
    modSpeaks = new Map()
    await update($, modChoices, list => (list.length === 0 ? list : []))
    $.clock.after(0, () => void runRules?.('prompt').catch(() => undefined))
    const title = e.session_title
    if (title !== undefined && title !== '') await update($, sessionTitle, () => title)
    try {
      const mine = (await $.ui.panes()).find(pane => pane.id === PANE)
      wasShown = mine !== undefined && mine.isPlaced && mine.isShown
    } catch {
      wasShown = false
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // While a main-loop turn runs its own requests keep the cache warm: no pings.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      isMainTurnRunning = true
      $.clock.after(0, () => void runRules?.('turn.start').catch(() => undefined))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The end of each main-loop turn starts a summary. It runs in the
  // background (session.start's closure), so this hook returns at once.
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      isMainTurnRunning = false
      // The turn's last request wrote or read the cache: the keep-alive counts from now.
      if (keepWarm) {
        const now = await $.clock.now()
        await update($, cacheWatch, () => ({ touchedAt: now, activeAt: now, pings: 0, stopped: null }))
        $.clock.after(0, () => void armKeepWarm?.().catch(() => undefined))
      }
    }
    if (e.agentId === undefined && e.reason === 'answer') {
      lastAnswer = e.answer
      // Diff took the pane over during the turn: close and reopen is what
      // brings Sidekick's tab back to the front (a plain open doesn't).
      if (wasShown) {
        $.clock.after(0, () => void (async () => {
          const mine = (await $.ui.panes()).find(pane => pane.id === PANE)
          if (mine !== undefined && mine.isPlaced && !mine.isShown) {
            await $.ui.close({ id: PANE })
            await $.ui.open({ id: PANE, title: TITLE, columns: width })
          }
        })().catch(() => undefined))
      }
      // On a timer, so the fork runs after this hook has answered.
      if (await read($, enabled)) {
        // The turn's fork feeds the pane's summary and the session log: it runs if either is on.
        if (hasMod('summaries') || hasMod('session-log')) {
          pendingTurns++
          // Every Nth turn, and the first one so the pane has something early.
          if (shouldSummarize(pendingTurns, every, (await read($, summary)) !== null)) {
            const owing: Owed = { turn: await $.session.turns(), answer: e.answer.slice(0, 4000), covers: pendingTurns }
            await update($, owed, () => owing)
            $.clock.after(0, () => void summarize?.())
          }
        }
        if (hasMod('context-reminders')) $.clock.after(0, () => void checkContext?.().catch(() => undefined))
        // A mood a mod set lasts until the turn after it ends.
        if (isModMood) {
          isModMood = false
          await update($, mood, () => 'idle')
          setMood(shownMood(true, 'idle'))
        }
        $.clock.after(0, () => void (async () => {
          await runRules?.('turn.complete')
          await runRules?.('context')
        })().catch(() => undefined))
      }
    }
    return result
  })

  // A compaction (the button, /compact, or the engine's own) starts a new
  // cycle: the reminder goes and the mascot calms down.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && !('skip' in result)) {
      await update($, reminder, () => null)
      await update($, dismissed, () => null)
      await update($, mood, current => (current === 'worried' || current === 'alarmed' ? 'idle' : current))
      setMood(shownMood(await read($, enabled), await read($, mood)))
      // The mods' context rules re-arm, and their compact rules run.
      await update($, modFired, () => [])
      $.clock.after(0, () => void runRules?.('compact').catch(() => undefined))
    }
    return result
  }).catch(($, e, next) => next(e)) // replay-safe: the compaction already ran, it isn't redone

  // /sidekick is answered here in code, so it starts no model turn. Its output
  // line is still read by the model, as every plugin command's is: keep it short.
  on('command.run', { command: 'sidekick' }, async ($, e) => {
    const args = e.args.trim()
    const verb = (args.split(/\s+/)[0] ?? '').toLowerCase()
    const rest = args.slice(verb.length).trim()
    switch (verb) {
      case '': {
        // The usual pane: the settings (and the picker) close.
        await update($, configOpen, () => false)
        if (pickerOn) await closePicker?.()
        const opened = await $.ui.open({ id: PANE, title: TITLE, columns: width })
        return {
          text: opened.isPlaced
            ? 'Sidekick is open.'
            : `Sidekick will show when there is room (${opened.reason}).`,
        }
      }
      case 'close':
        await update($, configOpen, () => false)
        if (pickerOn) await closePicker?.()
        await $.ui.close({ id: PANE })
        return { text: 'Sidekick closed. /sidekick opens it again.' }
      case 'sleep': {
        if (setAwake === undefined) return { text: 'Sidekick is still starting.' }
        // A toggle: asleep wakes, awake sleeps.
        const isOn = !(await read($, enabled))
        await setAwake(isOn)
        return { text: isOn ? 'Sidekick is awake.' : 'Sidekick is asleep. /sidekick sleep wakes it.' }
      }
      case 'config': {
        // The mascot and mod files are the interface: add or delete one and the next look sees it.
        await reloadMascots?.()
        await reloadUserMods?.()
        await update($, configOpen, () => true)
        const opened = await $.ui.open({ id: PANE, title: TITLE, columns: width })
        // Nothing for the transcript (or the model) when the pane shows it.
        return opened.isPlaced ? {} : { text: `The settings will show in the pane when there is room (${opened.reason}).` }
      }
      case 'ask': {
        if (rest === '') return { text: 'Usage: /sidekick ask <question>' }
        const question = rest
        const seq = ++askSeq
        await update($, ask, () => ({ question, answer: null, error: null }))
        await update($, mood, () => 'thinking')
        setMood(shownMood(await read($, enabled), 'thinking'))
        // The person asked, so the pane is placed at any width.
        void $.ui.open({ id: PANE, title: TITLE, columns: width })

        // On a timer, not awaited: a fork can outlast a hook's budget, so it
        // runs after this hook has answered. The pane shows the answer.
        $.clock.after(0, () => void (async () => {
          const started = await $.clock.now()
          const prompt = askPrompt(question)
          const result = await $.model.fork(lowEffort ? { prompt, effort: 'low' } : { prompt })
          const ms = (await $.clock.now()) - started
          if ('usage' in result) {
            const { usage, effort } = result
            await touchCache?.()
            await update($, costs, c => addFork(c, usage, effort, ms))
          }
          if (seq !== askSeq) return // a newer question took its place

          const answer = result.isAnswered ? result.text.trim() : ''
          const error =
            answer !== ''
              ? null
              : result.isAnswered
                ? 'The reply was empty.'
                : result.reason === 'nothing-to-fork'
                  ? 'Nothing to ask about yet: the session has no turn to read.'
                  : result.reason === 'api-error'
                    ? `The API refused the question${result.status === null ? '' : ` (${result.status})`}.`
                    : `No answer (${result.reason}).`
          await update($, ask, () => ({ question, answer: error === null ? answer : null, error }))
          const after: Mood = error === null ? 'happy' : 'idle'
          await update($, mood, () => after)
          setMood(shownMood(await read($, enabled), after))
          if (after === 'happy') {
            $.clock.after(HAPPY_MS, () => {
              void (async () => {
                if ((await read($, mood)) !== 'happy') return
                await update($, mood, () => 'idle')
                setMood(shownMood(await read($, enabled), 'idle'))
              })()
            })
          }
        })())

        // Nothing for the transcript (or the model): the answer is the pane's.
        return {}
      }
      case 'note': {
        if (rest === '') return { text: 'Usage: /sidekick note <text>' }
        await update($, notes, list => [...list, rest])
        if (appendLog !== undefined) {
          const at = await $.clock.now()
          appendLog(noteEntry(rest, at), rest).catch((error: unknown) => {
            $.ui.toast(`Sidekick couldn't write the session log: ${String(error)}`)
          })
        }
        return { text: `Sidekick noted: ${rest}` }
      }
      case 'status': {
        const isOn = await read($, enabled)
        const count = (await read($, notes)).length
        const pane = (await $.ui.panes()).find(p => p.id === PANE)
        const paneWord = pane === undefined ? 'closed' : pane.isPlaced ? 'open' : 'waiting for room'
        const spent = await read($, costs)
        const lines = [
          `Sidekick is ${isOn ? 'awake' : 'asleep'}, pane ${paneWord}. ` +
            `${count} note${count === 1 ? '' : 's'} this session.`,
          isLite
            ? `Summaries: lite, on ${liteModel} (no cache, digest of the last prompt and reply).`
            : `Summary effort: ${lowEffort ? 'low' : 'session level'}.`,
        ]
        const version = await read($, updateCheck)
        if (version !== null && version.running !== null) {
          lines.push(
            version.status === 'available'
              ? `Version ${version.running}; ${String(version.latest)} is out (${UPDATE_COMMAND}, then /reload-plugins).`
              : `Version ${version.running}${version.status === 'current' ? ', up to date' : ''}.`,
          )
        }
        // Where the session draws and where the pane stands: the first thing to read when
        // the pane does not show on a surface (a phone through Remote Control, say).
        try {
          const surfaces = await $.session.surfaces()
          const mine = (await $.ui.panes()).find(pane => pane.id === PANE)
          const standing =
            mine === undefined
              ? 'closed'
              : `${mine.isPlaced ? 'placed' : 'waiting for room'}, ${mine.isShown ? 'in front' : 'behind another tab'}`
          lines.push(
            `Drawing on: ${surfaces.length === 0 ? 'nothing' : surfaces.join(', ')}. Pane: ${standing}. ` +
              `This command came from: ${e.origin.kind}.`,
          )
        } catch {
          // Not available here; the rest of the status stands.
        }
        if (keepWarm) {
          const w = await read($, cacheWatch)
          const now = await $.clock.now()
          lines.push(
            w.touchedAt === null
              ? `Cache keep-alive: on (${cacheTtl}), waiting for the first turn.`
              : `Cache keep-alive: on (${cacheTtl}), ${w.pings} ping${w.pings === 1 ? '' : 's'} since your last turn, ` +
                  (w.stopped === null
                    ? `next in ${duration(pingDelay(w.touchedAt, now, cacheTtl))}.`
                    : `stopped (${w.stopped}) until your next turn.`),
          )
        }
        lines.push(`Mods: ${modList.length === 0 ? 'none' : modList.join(', ')}.`)
        if (foundMods.length > 0) {
          const bad = foundMods.filter(f => f.reason !== undefined).length
          lines.push(
            `Your mods: ${foundMods.length} in ${MOD_FOLDER}/, ${userMods.length} running` +
              `${bad === 0 ? '' : `, ${bad} with a problem (see /sidekick config)`}.`,
          )
        }
        if (hasLocalSettings) lines.push('Settings: settings.json, with settings.local.json on top (its keys win).')
        // What the reminder check sees: checked as each turn ends, so it can lag the fill.
        if (hasMod('context-reminders')) {
          const fill = (await $.session.usage()).context.percent
          const due = await read($, reminder)
          const quiet = await read($, dismissed)
          lines.push(
            `Context: ${fill === undefined ? 'unknown' : `${Math.round(fill)}%`} full; reminders at ${thresholds.caution}% and ${thresholds.alert}% (checked as each turn ends); ` +
              (due !== null
                ? `showing the ${due.level} reminder.`
                : quiet !== null
                  ? `the ${quiet} reminder was dismissed: quiet until a higher level or a compaction.`
                  : 'none showing.'),
          )
        }
        const file = await read($, log)
        if (hasMod('session-log')) lines.push(file === null ? 'No session log yet.' : `Log: ${file.path}`)
        if (spent.last === null) {
          lines.push('No summaries yet.')
        } else {
          const l = spent.last
          lines.push(
            `Forks (summaries and asks): ${spent.forks}, totalling ${thousands(spent.cacheRead)} cache-read, ` +
              `${thousands(spent.cacheWrite)} cache-write, ${thousands(spent.input)} uncached input, ` +
              `${thousands(spent.output)} output tokens.`,
            `Last: ${thousands(l.cacheRead)} cache-read, ${thousands(l.cacheWrite)} cache-write, ` +
              `${thousands(l.input)} uncached, ${thousands(l.output)} output` +
              `${l.effort === undefined ? '' : `, effort ${l.effort}`}, ${(l.ms / 1000).toFixed(1)}s.`,
          )
        }
        return { text: lines.join('\n') }
      }
      default: {
        // Right after a start or a reload the mods may still be loading: wait for them, briefly.
        if (isLoadingMods) await Promise.race([modsLoaded, $.clock.sleep(MODS_WAIT_MS)])
        const answers = (): boolean => modCommands(userMods).some(c => c.word === verb)
        // A mod added (or fixed) since the folder was last read: read it again before saying no.
        if (!answers() && verb !== 'help') await reloadUserMods?.()
        // A word one of the project's mods answers: its rules run after this hook has answered.
        if (answers()) {
          if (!(await read($, enabled))) return { text: 'Sidekick is asleep. /sidekick sleep wakes it.' }
          $.clock.after(0, () => void runRules?.('command', { word: verb, args: rest }).catch(() => undefined))
          return {}
        }
        return { text: verb === 'help' ? helpText() : `Unknown: ${verb}\n${helpText()}` }
      }
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await read($, mascotPick) // subscribes: switching mascots redraws the pane
    const isPicking = await read($, picker)
    const isConfig = await read($, configOpen)
    const suggested = await read($, modChoices)
    const isOn = await read($, enabled)
    const sprite = currentSprite(shownMood(isOn, await read($, mood)))
    const noteList = await read($, notes)
    const last = await read($, summary)
    const check = await read($, updateCheck)
    const isBusy = await read($, isSummarizing)
    const failed = await read($, summaryError)
    const asked = await read($, ask)
    const due = await read($, reminder)
    const file = await read($, log)
    // Subscribes too: switching a mod on or off redraws the pane without what it drew.
    const shown = await read($, modsOn)
    const showsMod = (name: string): boolean => (Array.isArray(shown) ? shown : modList).includes(name)
    const { Box, Text, Button, Select } = $.ui.resolve(e)

    // A throw while drawing blanks the whole pane, mascot included. Values stored
    // before a reload can have an older shape, so each part draws inside a guard
    // and falls back to a dim line; the mascot and heading never depend on them.
    const str = (value: unknown): string =>
      typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
    const section = (name: string, draw: () => RenderChildren): RenderChildren => {
      try {
        return draw()
      } catch {
        return <Text dimColor>({name} unavailable)</Text>
      }
    }

    // A click's change holds at once; a toast only when saving it went elsewhere or failed.
    const tell = (note: string): void => {
      if (note !== '') $.ui.toast(note)
    }
    // Puts text in the main prompt box, never sending it and never over a draft: after it instead.
    const fillBox = (text: string): void => {
      void (async () => {
        const box = await $.prompt.read()
        const isEmpty = box.text.trim() === ''
        const result = await $.prompt.fill({ text: isEmpty ? text : ` ${text}`, mode: isEmpty ? 'replace' : 'append' })
        if (!result.isFilled) {
          $.ui.toast(
            result.refusal === 'dialog'
              ? "Can't fill the prompt while a dialog is open."
              : "Couldn't put that in the prompt box.",
          )
        }
      })().catch(() => $.ui.toast("Couldn't put that in the prompt box."))
    }
    const STARTING = 'Sidekick is still starting: try again in a moment.'
    const chooseMascot = async (name: string): Promise<void> => {
      if (switchMascot === undefined) return $.ui.toast(STARTING)
      tell(await switchMascot(name))
    }

    let art: RenderChildren = null
    if (showsMod('mascot')) {
      try {
        const palette = mascotPalette()
        if (e.surface === 'terminal') {
          const { Raster } = $.ui.resolve(e)
          art = <Raster key={RASTER_KEY} columns={COLUMNS} rows={ROWS} cells={rasterCells(sprite, palette)} />
        } else {
          const { Svg } = $.ui.resolve(e)
          art = <Svg source={svgSource(sprite, palette)} alt={`Sidekick the ${mascotLabel()}`} width={72} height={64} />
        }
      } catch {
        art = null
      }
    }

    // Docked beside the transcript the pane is tall and narrow: mascot on top. Inline
    // above the prompt (a narrow window, or the main-screen layout) it is short
    // and wide, so the mascot sits beside the text instead of pushing it off screen.
    const isInline = e.props.placement === 'inline'
    // Inline, every row is one the prompt loses: one caption line, and the log line and
    // older notes are left to the docked pane.
    const heading = (
      <Box flexDirection="column" alignItems="center">
        {art}
        <Text bold>{isInline && !isOn ? 'Sidekick (asleep)' : 'Sidekick'}</Text>
        {!isInline && <Text dimColor>{isOn ? 'Watching this session' : 'Asleep. /sidekick sleep wakes me'}</Text>}
      </Box>
    )

    // Before the first turn there is nothing to sum up, so the pane says which version runs and
    // whether a newer one is out; once a turn has been summed up only a waiting update stays.
    const hasWelcome = check !== null && last === null
    const body = (
      <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
        {section('welcome', () => {
          if (check === null || (last !== null && check.status !== 'available')) return null
          const isNew = check.status === 'available'
          return (
            <Box flexDirection="column">
              {last === null ? <Text bold>Welcome back.</Text> : <Text bold color="yellow">Update available</Text>}
              {last === null && check.running !== null && <Text>Running Sidekick {check.running}.</Text>}
              {check.status === 'checking' && <Text dimColor>Checking for updates…</Text>}
              {check.status === 'current' && <Text>Up to date.</Text>}
              {check.status === 'failed' && <Text dimColor>Couldn't check for updates.</Text>}
              {isNew && <Text color="yellow">Sidekick {str(check.latest)} is out.</Text>}
              {isNew && <Text dimColor>The button types the command; press Enter, then run /reload-plugins.</Text>}
              {isNew && <Button key="update" label="Fill in the update command" onPress={() => fillBox(UPDATE_COMMAND)} />}
            </Box>
          )
        })}
        {section('summary', () => showsMod('summaries') && !(hasWelcome && !isBusy && failed === null) && (
          <Box flexDirection="column">
            <Text bold>{last === null ? 'Last turn' : `Turn ${str(last.turn)}`}</Text>
            {isBusy && <Text dimColor>Summing up…</Text>}
            {last === null && !isBusy && failed === null && (
              <Text dimColor>Nothing yet. I'll sum up each turn here.</Text>
            )}
            {last !== null && <Text>{str(last.did)}</Text>}
            {last !== null &&
              Array.isArray(last.problems) &&
              last.problems.map(problem => <Text color="red">! {str(problem)}</Text>)}
            {failed !== null && !isBusy && <Text dimColor>Couldn't summarize: {str(failed)}</Text>}
          </Box>
        ))}
        {section('next step', () => {
          // The fork's choices, then the project's mods' suggestions, as buttons (at most three).
          const next = showsMod('summaries') && last !== null ? str(last.next) : ''
          const forkChoices = showsMod('summaries') && last !== null && next !== '' && Array.isArray(last.choices) ? last.choices : []
          const buttons = [...forkChoices, ...(Array.isArray(suggested) ? suggested : [])].slice(0, CHOICES_MAX)
          if (next === '' && buttons.length === 0) return null
          return (
            <Box flexDirection="column">
              <Text bold>Next</Text>
              {next !== '' && <Text>{next}</Text>}
              {buttons.map((choice, index) => (
                <Button
                  key={`choice-${index}`}
                  label={str(choice.label)}
                  onPress={() => fillBox(str(choice.prompt))}
                />
              ))}
            </Box>
          )
        })}
        {section('suggestion', () => showsMod('context-reminders') && due !== null && (
          <Box flexDirection="column">
            <Text bold color={due.level === 'alert' ? 'red' : 'yellow'}>
              Suggestion
            </Text>
            <Text>{reminderText(due.level, due.percent)}</Text>
            {due.note !== null && <Text dimColor>{str(due.note)}</Text>}
            <Box flexDirection="row" gap={1}>
              <Button
                key="compact"
                label="Compact now"
                onPress={() => {
                  $.clock.after(0, () => void prepareCompact?.().catch(() => $.ui.toast("Couldn't put /compact in the prompt box.")))
                }}
              />
              <Button
                key="dismiss"
                label="Dismiss"
                onPress={() => {
                  // Quiet until a higher level, or until a compaction starts a new cycle.
                  const level = due.level
                  void (async () => {
                    await update($, dismissed, () => level)
                    await update($, reminder, () => null)
                    await update($, mood, () => 'idle')
                    setMood(shownMood(await read($, enabled), 'idle'))
                  })()
                }}
              />
            </Box>
          </Box>
        ))}
        {section('question', () => asked !== null && (
          <Box flexDirection="column">
            <Text bold>You asked: {str(asked.question)}</Text>
            {asked.answer === null && asked.error === null && <Text dimColor>Thinking…</Text>}
            {asked.answer !== null && <Text>{str(asked.answer)}</Text>}
            {asked.error !== null && <Text dimColor>{str(asked.error)}</Text>}
          </Box>
        ))}
        {section('notes', () => noteList.length > 0 && (
          <Box flexDirection="column">
            <Text bold>Notes</Text>
            {noteList.slice(-(isInline ? INLINE_NOTES_SHOWN : NOTES_SHOWN)).map(note => (
              <Text>• {str(note)}</Text>
            ))}
          </Box>
        ))}
        {section('log', () => !isInline && showsMod('session-log') && file !== null && <Text dimColor>Log: {fileName(file.number, file.slug)}</Text>)}
      </Box>
    )

    // /sidekick config: every click applies at once and is saved in the settings file.
    const settingsView = (): RenderChildren => {
      const names = enabledNames()
      const current = mascotNamed(wantedMascot)
      const list = Array.isArray(shown) ? shown : modList
      // Names in the list with no mod behind them: neither built in nor a folder of the project's.
      const notMods = list.filter(name => !isBuiltin(name) && !foundMods.some(f => f.name === name))
      const switchTo = async (name: string, isOn: boolean): Promise<void> => {
        if (switchMod === undefined) return $.ui.toast(STARTING)
        const note = await switchMod(name, isOn)
        tell(isOn && name === 'keep-warm' ? `Keep-warm starts when your next turn ends.${note === '' ? '' : ` ${note}`}` : note)
      }
      return (
        <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
          <Text bold>Settings</Text>
          <Button
            key="cfg-awake"
            label={isOn ? 'Awake: click to sleep' : 'Asleep: click to wake'}
            onPress={async () => {
              if (setAwake === undefined) return $.ui.toast(STARTING)
              await setAwake(!isOn)
            }}
          />
          {section('mascot', () => showsMod('mascot') && names.length > 0 && (
            <Box flexDirection="column">
              <Select
                key="cfg-mascot"
                label="Mascot: "
                options={names.map(name => ({ value: name, label: originOf(name) === 'project' ? `${name} (yours)` : name }))}
                value={names.includes(current) ? current : names[0]}
                onSelect={value => chooseMascot(value).catch(() => $.ui.toast("Couldn't switch the mascot."))}
              />
              <Button
                key="cfg-browse"
                label="See them all"
                onPress={async () => {
                  pickerOn = true
                  await update($, picker, () => true)
                  const across = Math.min(names.length, PICKER_MAX, 4)
                  // Wide enough for a few side by side; the dock clamps it to what fits.
                  await $.ui.open({ id: PANE, title: TITLE, columns: Math.max(width, across * (PICKER_CELL + PICKER_GAP) + 2) })
                  startPicker?.()
                }}
              />
              {skippedMascots.map(problem => <Text dimColor>Skipped {problem}</Text>)}
            </Box>
          ))}
          {section('mods', () => (
            <Box flexDirection="column">
              <Text bold>Mods</Text>
              {BUILTIN_MODS.map(mod => {
                const isModOn = list.includes(mod.name)
                return (
                  <Box key={`cfg-row-${mod.name}`} flexDirection="row" gap={1}>
                    <Button
                      key={`cfg-mod-${mod.name}`}
                      label={`[${isModOn ? 'x' : ' '}] ${mod.name}`}
                      onPress={() => switchTo(mod.name, !isModOn)}
                    />
                    <Text dimColor>{mod.short}</Text>
                  </Box>
                )
              })}
              {foundMods.length === 0 && <Text dimColor>Add your own in {MOD_FOLDER}/</Text>}
              {foundMods.map(found => {
                const isModOn = list.includes(found.name)
                // A mod that failed its checks can't go on; one that is on can always come off.
                const canSwitch = found.mod !== undefined || isModOn
                return (
                  <Box key={`cfg-row-${found.name}`} flexDirection="column">
                    {canSwitch ? (
                      <Button
                        key={`cfg-mod-${found.name}`}
                        label={`[${isModOn ? 'x' : ' '}] ${found.name}`}
                        onPress={() => switchTo(found.name, !isModOn)}
                      />
                    ) : (
                      <Text>{found.name}</Text>
                    )}
                    {found.mod !== undefined && <Text dimColor>{found.mod.description}</Text>}
                    {found.reason !== undefined && <Text color="red">Can't run: {found.reason}</Text>}
                  </Box>
                )
              })}
              {notMods.length > 0 && <Text dimColor>Not mods (skipped): {notMods.join(', ')}</Text>}
              {notMods.length > 0 && (
                <Button
                  key="cfg-drop-unknown"
                  label="Take them off the list"
                  onPress={async () => {
                    if (switchMod === undefined) return $.ui.toast(STARTING)
                    // A typo in the settings file, say: it can come off the list, never go on.
                    let note = ''
                    for (const name of notMods) note = await switchMod(name, false)
                    tell(note)
                  }}
                />
              )}
            </Box>
          ))}
          <Button key="cfg-done" label="Done" onPress={() => update($, configOpen, () => false)} />
        </Box>
      )
    }

    if (isPicking && showsMod('mascot')) {
      // Everyone, in rows as wide as the pane allows. A throw here falls back to the usual pane.
      try {
        const names = enabledNames()
        const shown = names.slice(0, PICKER_MAX)
        const perRow = Math.max(1, Math.floor((e.props.bodyColumns + PICKER_GAP) / (PICKER_CELL + PICKER_GAP)))
        const shownMoodNow = shownMood(isOn, await read($, mood))
        const current = mascotNamed(wantedMascot)
        const rows: string[][] = []
        for (let i = 0; i < shown.length; i += perRow) rows.push(shown.slice(i, i + perRow))
        const drawn = (name: string): RenderChildren => {
          const { palette } = drawable(name)
          const sprite = pickerSprite(name, shownMoodNow)
          if (e.surface === 'terminal') {
            const { Raster } = $.ui.resolve(e)
            return <Raster key={`pick-${name}`} columns={COLUMNS} rows={ROWS} cells={rasterCells(sprite, palette)} />
          }
          const { Svg } = $.ui.resolve(e)
          return <Svg source={svgSource(sprite, palette)} alt={name} width={72} height={64} />
        }
        return (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="column" alignItems="center">
              <Text bold>Pick a mascot</Text>
              <Text dimColor>Click one to switch</Text>
            </Box>
            {rows.map((row, r) => (
              <Box key={`pick-row-${r}`} flexDirection="row" gap={PICKER_GAP}>
                {row.map(name => (
                  <Box key={`pick-${name}`} flexDirection="column" alignItems="center" width={PICKER_CELL}>
                    {drawn(name)}
                    <Button key={`pick-button-${name}`} label={name === current ? `${name} ✓` : name} onPress={() => chooseMascot(name)} />
                    {originOf(name) !== 'shipped' && <Text dimColor>yours</Text>}
                  </Box>
                ))}
              </Box>
            ))}
            {names.length > shown.length && <Text dimColor>+{names.length - shown.length} more</Text>}
            <Button
              key="pick-done"
              label="Done"
              onPress={async () => {
                await closePicker?.()
              }}
            />
          </Box>
        )
      } catch {
        // fall through to the usual pane
      }
    }

    // The mascot stays on top in the settings, so a switch shows at once.
    const main = isConfig ? settingsView() : body
    return isInline ? (
      <Box flexDirection="row" gap={2}>
        {heading}
        {main}
      </Box>
    ) : (
      <Box flexDirection="column" gap={1}>
        {heading}
        {main}
      </Box>
    )
  })
}
