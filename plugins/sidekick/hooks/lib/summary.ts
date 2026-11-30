// What Sidekick asks the fork (a turn summary, or the person's question), how
// it reads the reply, and how it counts the cost. Pure: no `$`, no state
// (register.tsx makes the calls and keeps the results).

import type { Choice, ForkCosts } from '../../types'

/** The fork's `usage`, as ModelUsage spells it. */
type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

/** The session's fork costs with one more fork added. */
export function addFork(costs: ForkCosts, usage: Usage, effort: string | undefined, ms: number): ForkCosts {
  return {
    forks: costs.forks + 1,
    input: costs.input + usage.input_tokens,
    cacheRead: costs.cacheRead + usage.cache_read_input_tokens,
    cacheWrite: costs.cacheWrite + usage.cache_creation_input_tokens,
    output: costs.output + usage.output_tokens,
    last: {
      input: usage.input_tokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens,
      output: usage.output_tokens,
      effort,
      ms,
    },
  }
}

/** The one message the fork answers for `/sidekick ask`. */
export function askPrompt(question: string): string {
  return [
    '[Sidekick] The user asked Sidekick, a side panel in this Claude Code session, a',
    'question about the session so far. It is not a request to the main assistant and',
    'needs no action. You have no tools here: do not call any. Answer straight away,',
    'without deliberating, in plain text of at most four sentences.',
    '',
    `Question: ${question}`,
  ].join('\n')
}

/** The longest final reply passed into the fork prompt, in characters. */
const ANSWER_LIMIT = 4000
const PROMPT_LIMIT = 1500

function clip(text: string): string {
  const t = text.trim()
  return t.length > PROMPT_LIMIT ? `${t.slice(0, PROMPT_LIMIT)}
[... cut at ${PROMPT_LIMIT} characters]` : t
}

/**
 * The one message the fork answers. The fork replays the main thread's last
 * request, which does not hold the turn's final reply, so the reply rides
 * along here. It asks for haste in words (no tools, no deliberation) so the
 * fork can leave effort unset and still read the main thread's cache. A `lite`
 * summary, which can't see the session, also gets the user's last prompt.
 */
export function forkPrompt(
  answer: string,
  wantName = false,
  covers = 1,
  userPrompt?: string,
  known?: LogContext,
): string {
  const span = covers > 1 ? `the last ${covers} turns` : 'this turn'
  const reply = answer.trim()
  const shown =
    reply === ''
      ? '(The turn ended with no visible reply.)'
      : reply.length > ANSWER_LIMIT
        ? `${reply.slice(0, ANSWER_LIMIT)}\n[... cut at ${ANSWER_LIMIT} characters]`
        : reply

  return [
    '[Sidekick] This message comes from Sidekick, a side panel that summarizes this',
    'Claude Code session for the user. It is not from the user and needs no action.',
    'You have no tools here: do not call any. Answer straight away, without',
    'deliberating, in exactly this format and nothing else:',
    '',
    `DID: <one sentence, at most 20 words: what the assistant did in ${span}>`,
    'NEXT: <one sentence, at most 20 words: the most useful next step for the user>',
    'CHOICES: <none, unless 2 or 3 clearly different next steps are open; then leave this empty and give one line each below>',
    "- <button label, at most 5 words> | <the prompt to send, in the user's voice, at most 25 words>",
    `PROBLEMS: <errors, failed commands or tests, reverted attempts or blockers hit in ${span}, separated by " | ", at most 3, or none>`,
    'LOG:',
    '- <2 to 4 short bullets for a session log: decisions, files changed, open questions>',
    ...(wantName
      ? ['NAME: <2 to 4 words naming what this whole session is about, kebab-case, e.g. project-init>']
      : []),
    'SUMMARY: <one sentence, at most 30 words: what this whole session is about and where it stands>',
    'TAGS: <2 to 5 lowercase kebab-case topic words, comma-separated, for finding this session later>',
    `FILES: <comma-separated repo paths created or changed in ${span}, or none>`,
    `COMMITS: <short git hashes of commits made in ${span}, comma-separated, or none>`,
    'OPEN: <unresolved questions or unfinished work, separated by " | ", or none>',
    '',
    ...(known === undefined ? [] : contextLines(known)),
    ...(userPrompt === undefined
      ? []
      : [
          'This is a standalone request: you cannot see the session. The user last asked:',
          '<<<',
          clip(userPrompt),
          '>>>',
          '',
        ]),
    `The assistant's final reply, at the end of ${span}, was:`,
    '<<<',
    shown,
    '>>>',
  ].join('\n')
}

/** What the session log already says, so the fork can update it rather than start over. */
export type LogContext = {
  summary: string
  open: string[]
  /** Tags used in earlier logs, most used first. */
  tags: string[]
}

function contextLines(known: LogContext): string[] {
  const lines: string[] = []
  if (known.summary !== '') lines.push(`The session log's summary so far: ${known.summary}`)
  if (known.open.length > 0) lines.push(`Its open items so far: ${known.open.join(' | ')}`)
  if (known.tags.length > 0) lines.push(`Reuse these tags when they fit: ${known.tags.join(', ')}`)
  if (lines.length > 0) lines.push('SUMMARY and OPEN replace those: keep what still holds.', '')
  return lines
}

export type ParsedSummary = {
  did: string
  next: string
  log: string[]
  /** The session's name, when the prompt asked for one and the reply gave it. */
  name?: string
  /** The whole session in a sentence (the log's `summary`). */
  overview?: string
  tags?: string[]
  files?: string[]
  commits?: string[]
  /** Two or three next steps as buttons; absent when the reply gave fewer than two. */
  choices?: Choice[]
  /** What went wrong on the turn; absent when the reply said none. */
  problems?: string[]
  /** Empty when the reply said there is nothing open. */
  open?: string[]
}

/** Reads the fork's reply; undefined when it holds nothing usable. */
export function parseSummary(text: string): ParsedSummary | undefined {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')

  let did = ''
  let next = ''
  let name: string | undefined
  let overview: string | undefined
  let tags: string[] | undefined
  let files: string[] | undefined
  let commits: string[] | undefined
  const choices: Choice[] = []
  let problems: string[] | undefined
  let open: string[] | undefined
  const log: string[] = []
  let inLog = false
  let inChoices = false

  for (const line of lines) {
    const field = /^\**(DID|NEXT|LOG|NAME|SUMMARY|TAGS|FILES|COMMITS|OPEN|CHOICES|PROBLEMS)\**\s*:\s*(.*)$/i.exec(line)
    if (field !== null) {
      const key = field[1]!.toUpperCase()
      const value = field[2]!.trim()
      inLog = key === 'LOG'
      inChoices = key === 'CHOICES'
      if (key === 'DID') did = value
      else if (key === 'NEXT') next = value
      else if (key === 'NAME') name = value === '' ? undefined : value
      else if (key === 'SUMMARY') overview = value === '' ? undefined : value.slice(0, 240)
      else if (key === 'TAGS') tags = splitList(value, ',').map(toTag).filter(tag => tag !== '').slice(0, 5)
      else if (key === 'FILES') files = splitList(value, ',').map(toPath).filter(path => path !== '').slice(0, 8)
      else if (key === 'COMMITS') commits = splitList(value, ',').map(toCommit).filter(hash => hash !== '').slice(0, 8)
      else if (key === 'CHOICES') pushChoice(choices, value)
      else if (key === 'PROBLEMS') problems = splitList(value, '|').map(item => item.slice(0, 160)).slice(0, 3)
      else if (key === 'OPEN') open = splitList(value, '|').map(item => item.slice(0, 160)).slice(0, 4)
      else if (value !== '') log.push(stripBullet(value))
      continue
    }
    if (inLog) log.push(stripBullet(line))
    else if (inChoices) pushChoice(choices, line)
  }

  // No DID and no NEXT: the reply ignored the format (a refusal, say). Its first
  // line is not a summary, so it is reported as a failure rather than shown as one.
  if (did === '' && next === '') return undefined

  const summary: ParsedSummary = { did, next, log: log.filter(item => item !== '').slice(0, 6) }
  if (name !== undefined) summary.name = name
  if (overview !== undefined) summary.overview = overview
  if (tags !== undefined) summary.tags = tags
  if (files !== undefined) summary.files = files
  if (commits !== undefined) summary.commits = commits
  // One option is just the next step: buttons are for a choice between several.
  if (choices.length >= 2) summary.choices = choices.slice(0, 3)
  if (problems !== undefined && problems.length > 0) summary.problems = problems
  if (open !== undefined) summary.open = open
  return summary
}

/** Adds `label | prompt` (bullet or not) to `choices`; "none" and blanks add nothing. */
function pushChoice(choices: Choice[], line: string): void {
  const text = stripBullet(line)
  if (/^(none|n\/a|-)?\.?$/i.test(text)) return
  const bar = text.indexOf('|')
  const label = (bar < 0 ? text.split(/\s+/).slice(0, 5).join(' ') : text.slice(0, bar)).trim().slice(0, 40)
  const prompt = (bar < 0 ? text : text.slice(bar + 1)).trim().slice(0, 300)
  if (label !== '' && prompt !== '') choices.push({ label, prompt })
}

/** A list field's items; "none" (or nothing) is an empty list. */
function splitList(value: string, separator: ',' | '|'): string[] {
  if (/^(none|n\/a|-)?\.?$/i.test(value.trim())) return []
  return value
    .split(separator)
    .map(item => item.trim())
    .filter(item => item !== '')
}

function toTag(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** A short or full git hash, lowercased; anything else is dropped. */
function toCommit(text: string): string {
  const hash = text.replace(/[`'"]/g, '').trim().toLowerCase()
  return /^[0-9a-f]{7,40}$/.test(hash) ? hash.slice(0, 7) : ''
}

function toPath(text: string): string {
  return text.replace(/[`'"]/g, '').replace(/\\/g, '/').trim()
}

function stripBullet(line: string): string {
  return line.replace(/^[-*•]\s*/, '').trim()
}

/** Whether a finished turn starts a summary: every Nth, and always while the pane has none. */
export function shouldSummarize(pendingTurns: number, every: number, hasSummary: boolean): boolean {
  return !hasSummary || pendingTurns >= every
}
