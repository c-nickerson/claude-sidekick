// Version check helpers: read a version out of a plugin.json, compare two. Pure, no `$`.

/**
 * Where the newest released plugin.json is: the public marketplace repo. Nothing about the person
 * or the project goes in the request; it is the same plain GET for everyone.
 */
export const LATEST_URL = 'https://raw.githubusercontent.com/c-nickerson/claude-sidekick/main/plugins/sidekick/.claude-plugin/plugin.json'

/** The typed command that updates the plugin from inside a session (then `/reload-plugins`). */
export const UPDATE_COMMAND = '/plugin marketplace update sidekick'

/** The `version` of a plugin.json's text: `1.2.3` (a leading `v` and anything after the third number are dropped), or null. */
export function versionOf(text: string | undefined): string | null {
  if (text === undefined) return null
  try {
    const parsed: unknown = JSON.parse(text)
    const version = typeof parsed === 'object' && parsed !== null ? (parsed as { version?: unknown }).version : undefined
    if (typeof version !== 'string') return null
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
    return match === null ? null : `${match[1]}.${match[2]}.${match[3]}`
  } catch {
    return null
  }
}

/** Whether version `latest` is newer than `running`, number by number (0.2.10 is newer than 0.2.9). */
export function isNewer(latest: string, running: string): boolean {
  const a = latest.split('.').map(Number)
  const b = running.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}
