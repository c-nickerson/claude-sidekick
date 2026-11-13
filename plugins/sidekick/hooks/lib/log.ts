// The session log: one Markdown file per session in .claude/sidekick/sessions/,
// named <n>-<slug>.md. Pure: naming, numbering and formatting only;
// register.tsx reads and writes the files.

import type { Summary } from '../../types'

/** Where the logs go, relative to the session's project root. */
export const LOG_DIR = '.claude/sidekick/sessions'

const SLUG_MAX = 40

/** `parts` joined onto `root` with the root's own separator (\ on Windows). */
export function joinPath(root: string, ...parts: string[]): string {
  const sep = root.includes('\\') ? '\\' : '/'
  const tail = parts.join('/').split('/').filter(part => part !== '')
  return [root.replace(/[\\/]+$/, ''), ...tail].join(sep)
}

/** A file-name-safe, kebab-case slug of `text`; "session" when nothing is left. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 6)
    .join('-')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '')
  return slug === '' ? 'session' : slug
}

/** One more than the highest `<n>-` prefix among `names`; 1 when there is none. */
export function nextNumber(names: readonly string[]): number {
  let highest = 0
  for (const name of names) {
    const match = /^(\d+)-/.exec(name)
    if (match !== null) highest = Math.max(highest, Number(match[1]))
  }
  return highest + 1
}

export function fileName(number: number, slug: string): string {
  return `${number}-${slug}.md`
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** `YYYY-MM-DD HH:MM` in the local time of the environment the hooks run in. */
export function stamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** `HH:MM`, as `stamp` reads the time. */
export function clockTime(ms: number): string {
  return stamp(ms).slice(11)
}

/**
 * The front matter every log opens with: a digest a reader (or a future
 * Claude session) can scan with `head` or `grep` without loading the turns.
 * One key per line, so it stays grep-friendly; lists use YAML's flow form.
 */
export type LogMeta = {
  session: number
  title: string
  id: string
  /** `YYYY-MM-DD HH:MM`, as `stamp` writes it. */
  started: string
  updated: string
  model: string
  /** The latest user turn the log covers. */
  turns: number
  /** What the whole session is about and where it stands. */
  summary: string
  tags: string[]
  /** Repo paths touched, oldest first. */
  files: string[]
  /** Git commits made, as short hashes, oldest first. */
  commits: string[]
  /** Unresolved questions and unfinished work, as of the latest turn. */
  open: string[]
}

/** What one entry changes in the front matter; an absent field is left alone. */
export type MetaPatch = {
  turn?: number
  summary?: string
  tags?: string[]
  files?: string[]
  commits?: string[]
  /** Replaces the list, so `[]` clears it. */
  open?: string[]
}

const TAGS_MAX = 8
const FILES_MAX = 25
const COMMITS_MAX = 40

const FENCE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

/** Plain when YAML would read it back as the same string, double-quoted (JSON) otherwise. */
function scalar(value: string): string {
  const plain =
    /^[A-Za-z0-9_./@-][A-Za-z0-9_./@: -]*$/.test(value) &&
    !value.endsWith(' ') &&
    !/^(true|false|null|yes|no|on|off|~|[+-]?[\d.]+)$/i.test(value) &&
    !value.includes(': ')
  return plain ? value : JSON.stringify(value)
}

const list = (items: readonly string[]): string => `[${items.map(scalar).join(', ')}]`

export function frontMatter(meta: LogMeta): string {
  return [
    '---',
    `session: ${meta.session}`,
    `title: ${scalar(meta.title)}`,
    `id: ${scalar(meta.id)}`,
    `started: ${scalar(meta.started)}`,
    `updated: ${scalar(meta.updated)}`,
    `model: ${scalar(meta.model)}`,
    `turns: ${meta.turns}`,
    `summary: ${JSON.stringify(meta.summary)}`,
    `tags: ${list(meta.tags)}`,
    `files: ${list(meta.files)}`,
    `commits: ${list(meta.commits)}`,
    `open: ${list(meta.open)}`,
    '---',
    '',
  ].join('\n')
}

/** One scalar as written by `scalar`: JSON-quoted or plain. */
function readScalar(raw: string): string {
  const text = raw.trim()
  if (text.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(text)
      if (typeof value === 'string') return value
    } catch {
      // fall through to the raw text
    }
  }
  return text
}

/** `[a, "b, c"]` into its items; commas inside quotes stay. */
function readList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  const items: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch === '\\' && quoted) {
      current += ch + (inner[++i] ?? '')
    } else if (ch === '"') {
      quoted = !quoted
      current += ch
    } else if (ch === ',' && !quoted) {
      items.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  items.push(current)
  return items.map(readScalar).filter(item => item !== '')
}

/**
 * The front matter and the rest of a log; null when the text has none (the
 * logs written before front matter existed). Missing keys read as empty.
 */
export function parseFrontMatter(text: string): { meta: LogMeta; body: string } | null {
  const match = FENCE.exec(text)
  if (match === null) return null
  const raw = new Map<string, string>()
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (field !== null) raw.set(field[1]!, field[2]!)
  }
  const text_ = (key: string): string => readScalar(raw.get(key) ?? '')
  const num = (key: string): number => {
    const n = Number(raw.get(key))
    return Number.isFinite(n) ? n : 0
  }
  const items = (key: string): string[] => readList(raw.get(key) ?? '')
  const meta: LogMeta = {
    session: num('session'),
    title: text_('title'),
    id: text_('id'),
    started: text_('started'),
    updated: text_('updated'),
    model: text_('model'),
    turns: num('turns'),
    summary: text_('summary'),
    tags: items('tags'),
    files: items('files'),
    commits: items('commits'),
    open: items('open'),
  }
  return { meta, body: text.slice(match[0].length) }
}

const unique = (items: readonly string[]): string[] => [...new Set(items)]

/** `meta` with `patch` applied and `updated` moved to `nowMs`. */
export function mergeMeta(meta: LogMeta, patch: MetaPatch, nowMs: number): LogMeta {
  const merged: LogMeta = { ...meta, updated: stamp(nowMs) }
  if (patch.turn !== undefined) merged.turns = Math.max(meta.turns, patch.turn)
  if (patch.summary !== undefined && patch.summary !== '') merged.summary = patch.summary
  if (patch.tags !== undefined) merged.tags = unique([...meta.tags, ...patch.tags]).slice(0, TAGS_MAX)
  if (patch.files !== undefined) merged.files = unique([...meta.files, ...patch.files]).slice(-FILES_MAX)
  if (patch.commits !== undefined) merged.commits = unique([...meta.commits, ...patch.commits]).slice(-COMMITS_MAX)
  if (patch.open !== undefined) merged.open = patch.open
  return merged
}

/**
 * `text` (a whole log) with `entry` appended and the front matter brought up to
 * date. A log without front matter just gets the entry: it predates the format
 * and is left as it was.
 */
export function appendEntry(text: string, entry: string, patch: MetaPatch, nowMs: number): string {
  const parsed = parseFrontMatter(text)
  if (parsed === null) return text + entry
  return frontMatter(mergeMeta(parsed.meta, patch, nowMs)) + parsed.body + entry
}

/** The tags used across `logs` (whole files), most used first: the vocabulary the fork is asked to reuse. */
export function commonTags(logs: readonly string[], limit = 30): string[] {
  const counts = new Map<string, number>()
  for (const text of logs) {
    for (const tag of parseFrontMatter(text)?.meta.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag)
}

export function header(file: {
  number: number
  slug: string
  startedAt: number
  model: string
  sessionId: string
}): string {
  const meta: LogMeta = {
    session: file.number,
    title: file.slug,
    id: file.sessionId,
    started: stamp(file.startedAt),
    updated: stamp(file.startedAt),
    model: file.model,
    turns: 0,
    summary: '',
    tags: [],
    files: [],
    commits: [],
    open: [],
  }
  return `${frontMatter(meta)}\n# Session ${file.number}: ${file.slug}\n`
}

export function turnEntry(summary: Summary): string {
  const lines = ['', `## Turn ${summary.turn} · ${clockTime(summary.at)}`, '']
  // Only a turn that hit trouble has the field, right under its heading.
  if (summary.problems !== undefined && summary.problems.length > 0) {
    lines.push('**Problems:**', ...summary.problems.map(item => `- ${item}`), '')
  }
  lines.push(`**Did:** ${summary.did}`)
  if (summary.next !== '') lines.push('', `**Next:** ${summary.next}`)
  if (summary.log.length > 0) lines.push('', ...summary.log.map(item => `- ${item}`))
  lines.push('')
  return lines.join('\n')
}

export function noteEntry(note: string, at: number): string {
  return ['', `## Note · ${clockTime(at)}`, '', note, ''].join('\n')
}
