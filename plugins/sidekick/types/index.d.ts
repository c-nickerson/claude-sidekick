/** What the fox is doing; picks the sprite frames the pane draws. */
export type Mood = 'idle' | 'thinking' | 'happy' | 'worried' | 'alarmed' | 'sleeping'

/** A next step the pane offers as a button: pressing it puts `prompt` in the prompt box. */
export type Choice = {
  /** The button's text. */
  label: string
  /** What goes in the box, in the user's voice. */
  prompt: string
}

/** One turn, summed up by the fork. */
export type Summary = {
  /** The user turn it covers (prompts sent so far this session). */
  turn: number
  did: string
  next: string
  /** When it arrived, ms since the epoch. */
  at: number
  /** Errors, failed commands or tests, reverts and blockers hit on the turn; absent when none. */
  problems?: string[]
  /** Two or three different next steps, as buttons; absent when there is one next step or none. */
  choices?: Choice[]
}

/** What summarizing has cost this session, in tokens, from the forks' usage. */
export type ForkCosts = {
  forks: number
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** The latest fork alone, with the effort it ran at and how long it took. */
  last: {
    input: number
    cacheRead: number
    cacheWrite: number
    output: number
    effort?: string
    ms: number
  } | null
}

/** The latest `/sidekick ask`: answer and error are both null while the fork runs. */
export type Ask = {
  question: string
  answer: string | null
  error: string | null
}

/**
 * A finished turn whose summary hasn't been written yet. It lives in state, not a
 * timer, so a hot reload (which drops timers and module variables) can't lose it:
 * session.start finishes whatever is owed.
 */
export type Owed = {
  /** The user turn that ended (prompts sent so far). */
  turn: number
  /** That turn's final reply, clipped: the fork's prefix doesn't hold it. */
  answer: string
  /** How many turns the summary covers. */
  covers: number
}

/** The context-fill threshold last announced. */
export type ReminderLevel = 'caution' | 'alert'

/** The standing context reminder; null until a threshold is crossed, and again after a compaction. */
export type Reminder = {
  level: ReminderLevel
  /** Context fill at the latest turn. */
  percent: number
  /** Set when a compact is under way or was refused: what the pane says instead of the button. */
  note: string | null
}

/** How long the prompt cache lives after its last read or write. */
export type CacheTtl = '5m' | '1h'

/** What the cache keep-alive knows: when the cache was last touched and what it has done since. */
export type CacheWatch = {
  /** When the cache was last read or written (a main turn ended, a fork read it), ms since the epoch; null before the first. */
  touchedAt: number | null
  /** When the person's latest turn ended: the idle limit counts from here. */
  activeAt: number | null
  /** Pings sent since that turn. */
  pings: number
  /** Why pinging stopped until the next turn ('idle', or the fork's refusal); null while it runs. */
  stopped: string | null
}

/** The latest skill run on a forked subagent: after a turn, or by `/sidekick run`. */
export type SkillRun = {
  /** The user turn it started in (prompts sent so far). */
  turn: number
  /** The skills it was asked to run, without the slash. */
  skills: string[]
  /** What started it: `after turn` or `you asked`. */
  origin: string
  /** Of those, the ones `$.command.list()` did not list when it started (run anyway). */
  unlisted: string[]
  status: 'running' | 'done' | 'failed'
  /** The forked subagent's id, null when none started. */
  agentId: string | null
  /** When it started, ms since the epoch. */
  startedAt: number
  /** How long it ran, once it ended. */
  ms: number | null
  /** The subagent's reply, clipped; null until it ends. */
  answer: string | null
  /** Why it failed or was refused. */
  error: string | null
  /** The subagent's usage at its end, as `turn.complete` gave it; null when none came. */
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number } | null
  /** Turn ends that started nothing because this run was still going. */
  skipped: number
}

declare module 'claude-code' {
  interface PluginState {
    sidekick: {
      /** Summaries, reminders and skill runs run while true; the mascot sleeps while false. */
      enabled: boolean
      /** The mods that are on, in the order they run (the `mods` setting); a switch redraws the pane. */
      mods: Shaped<string[]>
      mood: Mood
      /** The mascot chosen with /sidekick mascot; only there so a switch redraws the pane. */
      mascotPick: string
      /** `/sidekick mascot`: the pane shows every mascot to pick from. */
      picker: boolean
      /** Notes taken with `/sidekick note`, oldest first. */
      notes: Shaped<string[]>
      /** The latest turn summary, null before the first. */
      summary: Shaped<Summary | null>
      /** True while a fork is summarizing. */
      isSummarizing: boolean
      /** Why the last summary attempt failed, cleared by the next success. */
      summaryError: string | null
      costs: Shaped<ForkCosts>
      ask: Shaped<Ask | null>
      /** The turn waiting for its summary, null when none. */
      owed: Shaped<Owed | null>
      /** The level whose reminder was dismissed this cycle: it stays quiet until a higher one, or a compaction. */
      dismissed: ReminderLevel | null
      /** The context reminder showing in the pane, null when none. */
      reminder: Shaped<Reminder | null>
      /** The cache keep-alive's clock and count; only moves while the keep-warm mod is on. */
      cacheWatch: Shaped<CacheWatch>
      /** The latest skill run on a forked subagent, null before the first. */
      skillRun: Shaped<SkillRun | null>
    }
  }
}
