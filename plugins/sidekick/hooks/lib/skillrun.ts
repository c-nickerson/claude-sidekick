// Skill runs: Sidekick runs skills the project has on a forked subagent (a copy of the
// conversation with main's tools), in the background. Two things start one: the `afterTurn`
// setting after each turn, and `/sidekick run <skill>`.
// Pure helpers: no `$`, no state.

import type { SkillRun } from '../../types'

/** How the forked subagent's prompt starts: its own `turn.start` is told apart by it. */
export const SKILL_RUN_MARK = '[Sidekick skill run]'

/** How many skills one run may name. */
export const SKILLS_MAX = 5

/** A run still marked running after this long is taken as lost (a reload, a missed end), and a new one may start. */
export const SKILL_RUN_STALE_MS = 15 * 60_000

/** How much of the subagent's reply is kept for the pane and status. */
const ANSWER_MAX = 600

/** A skill name as the person types it, without the slash: letters, digits, `-`, `_`, `:` and `.`. */
const SKILL_NAME = /^[A-Za-z0-9][\w.:-]{0,63}$/

/** One skill name as typed (a leading `/` dropped), or null if it can't be one. */
export function skillName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().replace(/^\//, '')
  return SKILL_NAME.test(name) ? name : null
}

/**
 * Skill names read leniently (the `afterTurn` setting): each name once, at most SKILLS_MAX, and
 * anything that can't be a name dropped; not a list is no skills.
 */
export function pickSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const names = value.map(skillName).filter((n): n is string => n !== null)
  return [...new Set(names)].slice(0, SKILLS_MAX)
}

/**
 * `/sidekick run`'s words read strictly: the skills, or why not (none named, a word that can't
 * be a name, too many).
 */
export function parseRunArgs(args: string): { skills: string[] } | { problem: string } {
  const words = args.split(/\s+/).filter(w => w !== '')
  if (words.length === 0) return { problem: 'name a skill' }
  const bad = words.find(w => skillName(w) === null)
  if (bad !== undefined) return { problem: `"${bad}" isn't a skill name` }
  const skills = [...new Set(words.map(w => skillName(w) as string))]
  if (skills.length > SKILLS_MAX) return { problem: `at most ${SKILLS_MAX} skills at once` }
  return { skills }
}

/** The names the session's command list doesn't have (compared without case). */
export function unlistedSkills(names: readonly string[], listed: readonly string[]): string[] {
  const known = new Set(listed.map(n => n.toLowerCase()))
  return names.filter(n => !known.has(n.toLowerCase()))
}

/** `/a, /b` */
export const slashList = (names: readonly string[]): string => names.map(n => `/${n}`).join(', ')

/**
 * The one user message the forked subagent starts with. It holds the whole conversation, so it
 * must be told plainly that it is a side job: run the skills, nothing else, and report briefly.
 * `why` says what started it ("after the last turn ended", "because the person asked").
 */
export function skillRunPrompt(names: readonly string[], why: string): string {
  return [
    `${SKILL_RUN_MARK} This is a background fork of the conversation above, started by the`,
    `Sidekick plugin ${why}. The person is not reading this fork and will not answer questions`,
    'in it.',
    '',
    `Run ${names.length === 1 ? 'this skill' : 'these skills in order'} with the Skill tool: ${slashList(names)}.`,
    '',
    '- Do only what each skill asks. Do not continue, redo or comment on the main task, and do not',
    '  change any file a skill does not ask you to change.',
    '- If a skill cannot be found or fails, say so and go on to the next.',
    '- When done, reply with one line per skill: `/<name>: <what it did>`, or just `/<name>` if',
    '  there is nothing worth reporting. Nothing else.',
  ].join('\n')
}

/** What started a run, as the prompt says it. */
export function whyText(origin: string): string {
  return origin === 'you asked' ? 'because the person asked for it with /sidekick run' : 'after the last turn ended'
}

/** The subagent's reply, trimmed and clipped for the pane. */
export function clipAnswer(text: string): string {
  const t = text.trim()
  return t.length > ANSWER_MAX ? `${t.slice(0, ANSWER_MAX - 1)}…` : t
}

/** Seconds with one decimal: `12.3s`. */
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

/** The light blue of each skill's name in the pane; readable on light and dark themes. */
export const SKILLS_BLUE = '#5fafff'

/** How many lines of a skill's report the pane shows. */
const REPORT_LINES = 3

/**
 * The skill a report line names and the rest of it: `/name: text` or `/name` alone, the slash,
 * backticks and a list bullet optional, the name compared without case. Null if it names none.
 */
function reportLine(line: string, names: readonly string[]): { name: string; text: string } | null {
  const bare = line.replace(/^[-*•]\s*/, '').replace(/^`?\/?/, '')
  for (const name of names) {
    if (bare.slice(0, name.length).toLowerCase() !== name.toLowerCase()) continue
    const rest = bare.slice(name.length).replace(/^`/, '').trimStart()
    if (rest === '') return { name, text: '' }
    if (rest.startsWith(':')) return { name, text: rest.slice(1).trim() }
  }
  return null
}

/**
 * The subagent's reply split by skill, for the pane: each skill in the run's order with what it
 * reported, which may be nothing. A line starting `/name:` begins that skill's report; other lines
 * continue the one before. With one skill, a reply that ignores the format is all its report.
 */
export function skillReports(skills: readonly string[], answer: string | null): { name: string; info: string[] }[] {
  const reports = skills.map(name => ({ name, info: [] as string[] }))
  let current = reports.length === 1 ? reports[0] : undefined
  for (const raw of (answer ?? '').split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const hit = reportLine(line, skills)
    const named = hit === null ? undefined : reports.find(r => r.name === hit.name)
    if (hit !== null && named !== undefined) {
      current = named
      if (hit.text !== '') named.info.push(hit.text)
    } else {
      current?.info.push(line)
    }
  }
  for (const report of reports) report.info = report.info.slice(0, REPORT_LINES)
  return reports
}

/** The run's headline for `/sidekick status`. */
export function skillRunLine(run: SkillRun): string {
  const list = slashList(run.skills)
  switch (run.status) {
    case 'running':
      return `Running ${list}…`
    case 'done':
      return `Ran ${list}${run.ms === null ? '' : ` in ${secs(run.ms)}`}`
    case 'failed':
      return `Couldn't run ${list}: ${run.error ?? 'unknown reason'}`
  }
}
