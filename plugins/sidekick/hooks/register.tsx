// Sidekick's hooks module. Everything that touches `$` or `$.state` lives in
// this file: the engine wants `$` spelled at each call site and every state
// value declared (with literal plugin and key) in the file that uses it.
// Pure helpers live beside it: mascot.ts (sprites), animation.ts (frames),
// summary.ts (the fork's prompt and reply), log.ts (the session log's text).

import { atom, read, update } from 'claude-code'
import type { Register, RenderChildren } from 'claude-code'

import type { Ask, CacheTtl, CacheWatch, ForkCosts, LogFile, Mood, Owed, Reminder, ReminderLevel, Summary } from '../types'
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
  joinPath,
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
import { addFork, askPrompt, forkPrompt, parseSummary, shouldSummarize } from './lib/summary'
import type { LogContext } from './lib/summary'
import { USAGE_DIR, appendUsage, usageHeader } from './lib/usage'
import type { UsageRow } from './lib/usage'
import { DEFAULT_SETTINGS, SETTINGS_FILE, STATE_FILE, parseObject, parseState, withKey, withLog } from './lib/settings'
import type { Settings } from './lib/settings'

const PANE = 'sidekick'
const TITLE = 'Sidekick'
/** Where the project's own mascots live (see lib/mascots.ts). */
const MASCOT_FOLDER = '.claude/sidekick/mascots'
/** Notes shown in the pane; every note is also in the session log. */
const NOTES_SHOWN = 5
/** How long the mascot stays happy after a summary arrives. */
const HAPPY_MS = 2500
/** Most mascots the picker draws; the rest are counted. */
const PICKER_MAX = 20
/** Terminal columns a mascot takes in the picker, and the gap between two. */
const PICKER_CELL = 18
const PICKER_GAP = 2

const NO_COSTS: ForkCosts = { forks: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, last: null }

const enabled = atom({ plugin: 'sidekick', key: 'enabled' } as const, true)
const mood = atom({ plugin: 'sidekick', key: 'mood' } as const, 'idle' as Mood)
// The mascot chosen with /sidekick mascot. Only here so a switch redraws the pane: what is
// drawn comes from animation.ts, and the choice is saved in the plugin's `mascot` setting.
const mascotPick = atom({ plugin: 'sidekick', key: 'mascotPick' } as const, '')
// /sidekick mascot: the pane shows every mascot to pick from, instead of the summary.
const picker = atom({ plugin: 'sidekick', key: 'picker' } as const, false)
// Bump a tag when that value's shape changes: values stored earlier outlive a reload.
const notes = atom({ plugin: 'sidekick', key: 'notes' } as const, [] as string[], {
  shape: 'notes-1',
})
const summary = atom({ plugin: 'sidekick', key: 'summary' } as const, null as Summary | null, {
  shape: 'summary-1',
})
const isSummarizing = atom({ plugin: 'sidekick', key: 'isSummarizing' } as const, false)
const summaryError = atom({ plugin: 'sidekick', key: 'summaryError' } as const, null as string | null)
const costs = atom({ plugin: 'sidekick', key: 'costs' } as const, NO_COSTS, { shape: 'costs-1' })
const ask = atom({ plugin: 'sidekick', key: 'ask' } as const, null as Ask | null, { shape: 'ask-1' })
const log = atom({ plugin: 'sidekick', key: 'log' } as const, null as LogFile | null, { shape: 'log-1' })
// A turn ended and its summary isn't done: kept in state so a hot reload can't drop it.
const owed = atom({ plugin: 'sidekick', key: 'owed' } as const, null as Owed | null, { shape: 'owed-1' })
const sessionTitle = atom({ plugin: 'sidekick', key: 'sessionTitle' } as const, null as string | null)
// True while a fork works out what /compact should keep (after Compact now is pressed).

// The level whose suggestion was dismissed: no new one until a higher level or the next cycle.
const dismissed = atom({ plugin: 'sidekick', key: 'dismissed' } as const, null as ReminderLevel | null)
const reminder = atom({ plugin: 'sidekick', key: 'reminder' } as const, null as Reminder | null, {
  shape: 'reminder-1',
})

// Cache keep-alive: when the cache was last touched, and what pinging has done since.
const NO_WATCH: CacheWatch = { touchedAt: null, activeAt: null, pings: 0, stopped: null }
const cacheWatch = atom({ plugin: 'sidekick', key: 'cacheWatch' } as const, NO_WATCH, { shape: 'cacheWatch-1' })

const MOODS: readonly Mood[] = ['idle', 'thinking', 'happy', 'worried', 'alarmed', 'sleeping']

const HELP = [
  '/sidekick              open the Sidekick pane',
  '/sidekick close        close the pane',
  '/sidekick on | off     wake Sidekick or put it to sleep',
  '/sidekick now          summarize the last turn now',
  '/sidekick ask <q>      ask about the session; the answer shows in the pane',
  '/sidekick note <text>  add a note to the pane and the session log',
  '/sidekick log          show where this session is logged',
  '/sidekick status       show what Sidekick is doing and what summaries cost',
  '/sidekick mood <name>  preview an animation: idle, thinking, happy, worried, alarmed',
  '/sidekick mascot       pick a mascot: click one, then press Enter',
  '/sidekick mascot <name>  switch to a mascot',
  '/sidekick mascot list  the mascots, where each came from, and any file that was skipped',
  '/sidekick help         this list',
].join('\n')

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
/** Appends a row to this session's usage log (only when `trackUsage` is on); set by session.start. */
let recordUsage: ((row: Omit<UsageRow, 'at'>) => Promise<void>) | undefined
/** Counts asks, so an answer that arrives after a newer question is dropped. */
let askSeq = 0
/**
 * Whether Sidekick's tab was the one shown when the latest prompt was sent. The
 * built-in Diff tab takes the pane over when files change; if Sidekick was in
 * front before the turn and isn't after it, the turn's end puts it back.
 */
let wasShown = false
/**
 * Appends an entry to the session log, creating the file (named from the
 * session title, else `nameHint`) on the first entry; set by session.start.
 */
/** Context-fill thresholds for reminders; set by session.start. */
let thresholds: Thresholds = DEFAULT_THRESHOLDS
/** Checks the context fill after a turn; set by session.start. */
let checkContext: (() => Promise<void>) | undefined
/** Forks the instructions for /compact and puts the command in the prompt box; set by session.start. */
let prepareCompact: (() => Promise<void>) | undefined
/**
 * Appends an entry to the session log, creating the file (named from the
 * session title, else `nameHint`) on the first entry; set by session.start.
 */
let appendLog: ((entry: string, nameHint: string, patch?: MetaPatch) => Promise<LogFile>) | undefined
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
/** Whether the picker is showing, and which run of its timer is current; set by session.start. */
let pickerOn = false
let pickerRun = 0
/** Starts the picker's frame timer (one run at a time); set by session.start. */
let startPicker: (() => void) | undefined
/** The mascot the setting names; resolved once the folders are read. */
let wantedMascot: string = DEFAULT_SETTINGS.mascot

// The settings, from <project>/.claude/sidekick/settings.json (SETTINGS_FILE), read by
// session.start (so again on every hot reload). The defaults stand until then.
let autoOpen = true
let animate = true
let lowEffort = false
/** Testing aid: log every call's token counts (the main session's and Sidekick's) to a file. */
let trackUsage = false
/** 'lite': a small model summarizes from a digest of the turn, with no cache read and no history. */
let isLite = false
let liteModel: string = DEFAULT_SETTINGS.summaryModel
/** Summarize every Nth main-loop turn: each fork reads the whole context, so long sessions save by skipping. */
let every = 1
/** Cache keep-alive: ping the cache shortly before it would lapse while the person is away. */
let keepWarm = false
let cacheTtl: CacheTtl = pickTtl(undefined)
let maxIdleMs = pickMaxIdleMs(undefined)
/**
 * A request, not a grant: the dock clamps to 24..45% of the terminal, and a
 * width the person dragged it to wins.
 */
let width: number = DEFAULT_SETTINGS.width

/** Takes the settings file's values; a missing or odd value keeps its default (DEFAULT_SETTINGS). */
function applySettings(s: Settings): void {
  autoOpen = s.autoOpen !== false
  animate = s.animate !== false
  wantedMascot = typeof s.mascot === 'string' && s.mascot !== '' ? s.mascot : DEFAULT_SETTINGS.mascot
  lowEffort = s.summaryEffort === 'low'
  trackUsage = s.trackUsage === true
  isLite = s.summaryMode === 'lite'
  liteModel = typeof s.summaryModel === 'string' && s.summaryModel !== '' ? s.summaryModel : DEFAULT_SETTINGS.summaryModel
  every = Number.isInteger(s.summaryEvery) && Number(s.summaryEvery) > 1 ? Number(s.summaryEvery) : 1
  keepWarm = s.keepCacheWarm === true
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
    await $.command.register({
      name: 'sidekick',
      description: 'Talk to Sidekick: open the pane, summarize, turn it on/off, take a note',
      argumentHint: '[open|close|on|off|now|ask <question>|note <text>|log|status|mood <name>|mascot [name|list]|help]',
      // A note can be taken while a turn runs.
      immediate: true,
    })

    // Everything Sidekick keeps is in this project's .claude/sidekick/: nothing outside it.
    const root = await $.session.root()
    const settingsPath = joinPath(root, SETTINGS_FILE)
    const statePath = joinPath(root, STATE_FILE)
    let settingsText: string | undefined
    try {
      settingsText = (await $.fs.exists(settingsPath)) ? await $.fs.read(settingsPath) : undefined
    } catch {
      settingsText = undefined // unreadable: the defaults
    }
    applySettings(parseObject(settingsText))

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
    if ((await read($, log)) === null) {
      const earlier = saved.logs[sessionId]
      if (earlier !== undefined && (await $.fs.exists(earlier.path))) {
        await update($, log, () => earlier)
      }
    }

    // One write at a time, in order: each is a read and a rewrite of the file.
    let writing: Promise<unknown> = Promise.resolve()
    appendLog = (entry, nameHint, patch = {}) => {
      const run = writing.then(async () => {
        let file = await read($, log)
        if (file !== null && !(await $.fs.exists(file.path))) file = null // deleted meanwhile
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

    // The usage log: one table per session, rows appended in order. Off unless `trackUsage` is set.
    recordUsage = undefined
    if (trackUsage) {
      const usagePath = joinPath(await $.session.root(), `${USAGE_DIR}/${sessionId}.md`)
      let writingUsage: Promise<unknown> = Promise.resolve()
      recordUsage = row => {
        const run = writingUsage.then(async () => {
          const full: UsageRow = { ...row, at: await $.clock.now() }
          const text = (await $.fs.exists(usagePath))
            ? await $.fs.read(usagePath)
            : usageHeader(sessionId, new Date(startedAt).toLocaleString())
          await $.fs.write(usagePath, appendUsage(text, full))
        })
        writingUsage = run.catch(() => undefined)
        return run
      }
    }

    // A reminder from before a reload stands; a new session starts clean.
    if ((await $.session.turns()) === 0) await update($, reminder, () => null)

    if (animate) {
      const tick = (): void => {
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
        // The summary belongs to the turn that is owed, not to one that began while it ran.
        const forTurn = (await read($, owed))?.turn ?? (await $.session.turns())
        recordUsage?.({ turn: forTurn, who: 'sidekick', usage, ms, note: isLite ? `lite ${liteModel}` : `fork${effort === undefined ? '' : `, effort ${effort}`}` })
          .catch(() => undefined)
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
      const started = now
      const result = await $.model.fork({ prompt: PING_PROMPT })
      if (run !== keepRun) return
      now = await $.clock.now()
      if (result.isAnswered) {
        const { usage } = result
        await update($, cacheWatch, c => ({ ...c, touchedAt: now, pings: c.pings + 1 }))
        recordUsage?.({ turn: await $.session.turns(), who: 'sidekick', usage, ms: now - started, note: 'keep-alive ping' })
          .catch(() => undefined)
        await armKeepWarm?.()
      } else {
        const why =
          result.reason === 'api-error'
            ? `API error${result.status === null ? '' : ` ${result.status}`}`
            : result.reason
        await update($, cacheWatch, c => ({ ...c, stopped: why }))
      }
    }
    // After a reload the state remembers the last touch: pick the timer up where it was.
    if (keepWarm) void armKeepWarm().catch(() => undefined)

    // A reload can land right as a turn ends, taking the summary's timer with it:
    // finish whatever the last module left owed.
    const pending = await read($, owed)
    if (pending !== null && (await read($, enabled))) {
      lastAnswer = pending.answer
      pendingTurns = pending.covers
      $.clock.after(0, () => void summarize?.())
    }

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
    if (e.agentId === undefined) isMainTurnRunning = true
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
    // The main session's own cost for the turn, whether or not Sidekick is on.
    if (e.agentId === undefined && e.usage !== undefined) {
      recordUsage?.({ turn: await $.session.turns(), who: 'main', usage: e.usage, model: e.usage.model, ms: e.durationMs })
        .catch(() => undefined)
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
        pendingTurns++
        // Every Nth turn, and the first one so the pane has something early.
        if (shouldSummarize(pendingTurns, every, (await read($, summary)) !== null)) {
          const owing: Owed = { turn: await $.session.turns(), answer: e.answer.slice(0, 4000), covers: pendingTurns }
          await update($, owed, () => owing)
          $.clock.after(0, () => void summarize?.())
        }
        $.clock.after(0, () => void checkContext?.().catch(() => undefined))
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
      case '':
      case 'open': {
        const opened = await $.ui.open({ id: PANE, title: TITLE, columns: width })
        return {
          text: opened.isPlaced
            ? 'Sidekick is open.'
            : `Sidekick will show when there is room (${opened.reason}).`,
        }
      }
      case 'close':
        await $.ui.close({ id: PANE })
        return { text: 'Sidekick closed. /sidekick opens it again.' }
      case 'on':
      case 'off': {
        const isOn = verb === 'on'
        await update($, enabled, () => isOn)
        // Remembered in the project's state file, for the next session.
        try {
          const path = joinPath(await $.session.root(), STATE_FILE)
          const now = (await $.fs.exists(path)) ? await $.fs.read(path) : undefined
          await $.fs.write(path, withKey(now, 'enabled', isOn))
        } catch {
          // Not remembered: it holds for this session.
        }
        setMood(shownMood(isOn, await read($, mood)))
        return { text: isOn ? 'Sidekick is awake.' : 'Sidekick is asleep. /sidekick on wakes it.' }
      }
      case 'now': {
        if (!(await read($, enabled))) return { text: 'Sidekick is asleep. /sidekick on wakes it.' }
        if (summarize === undefined) return { text: 'Sidekick is still starting up.' }
        // On a timer, not awaited: a fork can outlast a hook's budget. The pane shows the result.
        $.clock.after(0, () => void summarize?.())
        return { text: 'Sidekick is summarizing the last turn.' }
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
            recordUsage?.({ turn: await $.session.turns(), who: 'ask', usage, ms, note: effort === undefined ? 'fork' : `fork, effort ${effort}` })
              .catch(() => undefined)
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
      case 'mood': {
        const wanted = MOODS.find(name => name === rest.toLowerCase())
        if (wanted === undefined) return { text: `Usage: /sidekick mood <${MOODS.join('|')}>` }
        await update($, mood, () => wanted)
        setMood(shownMood(await read($, enabled), wanted))
        return { text: `Sidekick's mood: ${wanted}.` }
      }
      case 'mascot': {
        // The files are the interface: add or delete one and the next look sees it.
        await reloadMascots?.()
        const name = rest.toLowerCase()

        if (name === '') {
          pickerOn = true
          await update($, picker, () => true)
          const count = Math.min(enabledNames().length, PICKER_MAX)
          const across = Math.min(count, 4)
          // Wide enough for a few side by side; the dock clamps it to what fits.
          await $.ui.open({ id: PANE, title: TITLE, columns: Math.max(width, across * (PICKER_CELL + PICKER_GAP) + 2) })
          startPicker?.()
          return { text: `Pick a mascot in the pane (${count}): click one, then press Enter.` }
        }

        if (name === 'list') {
          const current = mascotNamed(wantedMascot)
          const lines = enabledNames().map(n => `${n === current ? '*' : ' '} ${n} (${originOf(n) ?? 'shipped'})`)
          for (const problem of skippedMascots) lines.push(`Skipped ${problem}`)
          lines.push(...mascotFolders)
          return { text: lines.join('\n') }
        }

        const chosen = mascotOf(name)
        if (chosen === undefined) return { text: `Usage: /sidekick mascot [${enabledNames().join('|')}|list]` }
        wantedMascot = name
        setMascot(name)
        pickerOn = false
        pickerRun++ // stops the picker's timer
        pickerReset()
        await update($, picker, () => false)
        await update($, mascotPick, () => name) // redraws the pane
        // Saved in the project's settings file so it survives a reload; the switch holds for the session either way.
        let saved = ''
        try {
          const path = joinPath(await $.session.root(), SETTINGS_FILE)
          const now = (await $.fs.exists(path)) ? await $.fs.read(path) : undefined
          await $.fs.write(path, withKey(now, 'mascot', name))
        } catch (error) {
          saved = ` Not saved (${String(error)}): it lasts until the plugin reloads.`
        }
        return { text: `Sidekick is now the ${name}.${saved}` }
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
      case 'log': {
        const file = await read($, log)
        return {
          text:
            file === null
              ? 'No session log yet: it starts with the first summary or note.'
              : `This session is logged in ${file.path}`,
        }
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
        const file = await read($, log)
        lines.push(file === null ? 'No session log yet.' : `Log: ${file.path}`)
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
      default:
        return { text: verb === 'help' ? HELP : `Unknown: ${verb}\n${HELP}` }
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    await read($, mascotPick) // subscribes: switching mascots redraws the pane
    const isPicking = await read($, picker)
    const isOn = await read($, enabled)
    const sprite = currentSprite(shownMood(isOn, await read($, mood)))
    const noteList = await read($, notes)
    const last = await read($, summary)
    const isBusy = await read($, isSummarizing)
    const failed = await read($, summaryError)
    const asked = await read($, ask)
    const file = await read($, log)
    const due = await read($, reminder)
    const { Box, Text, Button } = $.ui.resolve(e)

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

    let art: RenderChildren = null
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

    // Docked beside the transcript the pane is tall and narrow: mascot on top. Inline
    // above the prompt (a narrow window, or the main-screen layout) it is short
    // and wide, so the mascot sits beside the text instead of pushing it off screen.
    const isInline = e.props.placement === 'inline'
    const heading = (
      <Box flexDirection="column" alignItems="center">
        {art}
        <Text bold>Sidekick</Text>
        <Text dimColor>{isOn ? 'Watching this session' : 'Asleep. /sidekick on wakes me'}</Text>
      </Box>
    )

    const body = (
      <Box flexDirection="column" gap={1} flexGrow={1} flexShrink={1}>
        {section('summary', () => (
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
        {section('next step', () =>
          last !== null && str(last.next) !== '' ? (
            <Box flexDirection="column">
              <Text bold>Next</Text>
              <Text>{str(last.next)}</Text>
              {Array.isArray(last.choices) &&
                last.choices.map((choice, index) => (
                  <Button
                    key={`choice-${index}`}
                    label={str(choice.label)}
                    onPress={() => {
                      const text = str(choice.prompt)
                      void (async () => {
                        // Never over a draft the person has typed: add to it instead.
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
                    }}
                  />
                ))}
            </Box>
          ) : null,
        )}
        {section('suggestion', () => due !== null && (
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
            {noteList.slice(-NOTES_SHOWN).map(note => (
              <Text>• {str(note)}</Text>
            ))}
          </Box>
        ))}
        {section('log', () => file !== null && <Text dimColor>Log: {fileName(file.number, file.slug)}</Text>)}
      </Box>
    )

    if (isPicking) {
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
        // Puts the command in the prompt box for the person to send: never over a draft.
        const fillWith = (name: string): void => {
          void (async () => {
            const box = await $.prompt.read()
            if (box.text.trim() !== '') {
              $.ui.toast(`Clear the prompt box first, then click ${name} again.`)
              return
            }
            const result = await $.prompt.fill({ text: `/sidekick mascot ${name}`, mode: 'replace' })
            if (!result.isFilled) {
              $.ui.toast(result.refusal === 'dialog' ? "Can't fill the prompt while a dialog is open." : "Couldn't put that in the prompt box.")
            }
          })().catch(() => $.ui.toast("Couldn't put that in the prompt box."))
        }
        return (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="column" alignItems="center">
              <Text bold>Pick a mascot</Text>
              <Text dimColor>Click one, then press Enter</Text>
            </Box>
            {rows.map((row, r) => (
              <Box key={`pick-row-${r}`} flexDirection="row" gap={PICKER_GAP}>
                {row.map(name => (
                  <Box key={`pick-${name}`} flexDirection="column" alignItems="center" width={PICKER_CELL}>
                    {drawn(name)}
                    <Button key={`pick-button-${name}`} label={name === current ? `${name} ✓` : name} onPress={() => fillWith(name)} />
                    {originOf(name) !== 'shipped' && <Text dimColor>yours</Text>}
                  </Box>
                ))}
              </Box>
            ))}
            {names.length > shown.length && <Text dimColor>+{names.length - shown.length} more</Text>}
            <Button
              key="pick-done"
              label="Done"
              onPress={() => {
                pickerOn = false
                pickerRun++ // stops the timer
                pickerReset()
                void update($, picker, () => false)
              }}
            />
          </Box>
        )
      } catch {
        // fall through to the usual pane
      }
    }

    return isInline ? (
      <Box flexDirection="row" gap={2}>
        {heading}
        {body}
      </Box>
    ) : (
      <Box flexDirection="column" gap={1}>
        {heading}
        {body}
      </Box>
    )
  })
}
