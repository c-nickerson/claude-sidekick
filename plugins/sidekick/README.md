# Sidekick

A side panel for Claude Code with a pixel-art mascot (ten to choose from, or draw your own) that keeps you company during a
session. After each turn it shows a short summary of what just happened and what to
do next, nudges you when the context window fills up, and writes a running log of
the session to your project.

Sidekick is a Claude Code **mod** (a plugin of function hooks). The mod API is early
access and changes between releases; it was built against Claude Code 2.1.322.

## What it does

- **Pane** beside the chat: the mascot on top, then the latest turn summary and a
  "Next" line, context reminders, and your notes. It animates in the terminal and
  draws a still image on other surfaces.
- **Turn summaries.** By default each summary is a fork of the conversation, so it
  reads the main thread's prompt cache instead of paying for the whole transcript
  again. A `lite` mode sends a short digest to a small model instead.
- **Context reminders.** When the context window crosses the caution (50%) and
  alert (75%) thresholds, the mascot turns worried or alarmed, a toast appears, and
  a **Suggestion** appears under Next with two actions: **Compact now** puts
  `/compact` in the prompt box for you to send, and **Dismiss** hides it (and calms
  the mascot) until a higher threshold or the next compaction cycle. Each threshold
  fires once per cycle.
- **Session log.** One Markdown file per session in
  `.claude/sidekick/sessions/<n>-<session-name>.md`, numbered from 1 and appended to
  after every turn. The files are plain text for you and for future Claude
  sessions to read; commit them if you want to keep them.

## Install and run

Requires Claude Code 2.1.322 or newer. Install it from the marketplace:

```
/plugin install sidekick --marketplace c-nickerson/claude-sidekick
```

That installs it for every project. To install it for one project only, run these in
that project's folder instead:

```
claude plugin marketplace add c-nickerson/claude-sidekick --scope project
claude plugin install sidekick@sidekick --scope project
```

`claude plugin update sidekick@sidekick` fetches a newer release. To try it without
installing, clone [the repo](https://github.com/c-nickerson/claude-sidekick) and load the folder directly:

```
claude --plugin-dir /path/to/claude-sidekick/plugins/sidekick
```

The pane opens at startup when the terminal is 144 columns wide or more. Run
`/sidekick` to open it at any width.

## The `/sidekick` command

| Command | What it does |
| --- | --- |
| `/sidekick` | Open the pane |
| `/sidekick close` | Close the pane |
| `/sidekick on` / `off` | Wake Sidekick or put it to sleep (remembered in the project) |
| `/sidekick now` | Summarize the last turn now |
| `/sidekick ask <question>` | Ask about the session; the answer shows in the pane |
| `/sidekick note <text>` | Add a note to the pane and the session log |
| `/sidekick log` | Show where this session is logged |
| `/sidekick status` | Show what Sidekick is doing and what summaries cost |
| `/sidekick mood <name>` | Preview an animation (idle, thinking, happy, worried, alarmed, sleeping) |
| `/sidekick mascot [name\|list]` | Open the mascot picker (click one to put its command in the prompt box), switch to `name`, or list them. The choice is saved in the `mascot` setting. Your own mascots are JSON files: see [Mascots](#mascots) |
| `/sidekick help` | List the commands |

## Settings

Set these in your project's `.claude/sidekick/settings.json` (plain JSON, one key per
setting; leave a key out for its default). Nothing is stored outside the project.
`settings.default.json` in this folder lists every setting at its default: copy it to start.

| Setting | Default | What it does |
| --- | --- | --- |
| `autoOpen` | on | Open the pane when a session starts |
| `width` | 40 | Columns the pane asks for when docked beside the chat |
| `summaryMode` | `fork` | `fork` summarizes on the session's model from its cache; `lite` sends a digest to a small model |
| `summaryModel` | `claude-haiku-5-5` | Model for `lite` summaries |
| `summaryEffort` | `session` | Effort for fork summaries; `low` is quicker but may write the whole conversation to a new cache entry on some models |
| `summaryEvery` | 1 | Summarize every Nth turn; larger values cut cost in long sessions |
| `cautionPercent` | 50 | Context fill that first suggests `/compact` |
| `alertPercent` | 75 | Context fill that urges `/compact` |
| `mascot` | `fox` | Which mascot to draw: one of the shipped ten (`fox`, `robot`, `jellyfish`, `axolotl`, `ghost`, `owl`, `duck`, `cat`, `dragon`, `dog`) or one of your own (`/sidekick mascot` switches it live) |
| `trackUsage` | off | For testing: write every call's token counts (the main session's and Sidekick's) to `.claude/sidekick/usage/<session id>.md` |
| `keepCacheWarm` | off | Ping the prompt cache with a tiny fork 30 seconds before it would expire while you're away. See [Keeping the cache warm](#keeping-the-cache-warm). |
| `cacheTtl` | `5m` | How long your cache lives after its last use: `5m` or `1h`. |
| `keepWarmMaxIdle` | 30 | Minutes after your last turn at which pinging stops. |
| `animate` | on | Let the mascot blink and move |

## Mascots

Ten ship with Sidekick: `fox` (the default), `robot`, `jellyfish`, `axolotl`, `ghost`,
`owl`, `duck`, `cat`, `dragon` and `dog`. `/sidekick mascot` opens a picker in the pane
with each one animated; clicking one puts `/sidekick mascot <name>` in your prompt box
for you to send. `/sidekick mascot list` shows where each came from and any file that
was skipped, and why.

A mascot is a JSON file, `<name>.json`: an 18×16 pixel sprite for each mood (`idle`,
`thinking`, `happy`, `worried`, `alarmed`, `sleeping`), with up to eight colors.
Sidekick reads two folders, and the second wins by name:

1. This plugin's `mascots/` folder (the shipped ten; an update replaces it).
2. Your project's `.claude/sidekick/mascots/`.

To make your own, copy a shipped file into `.claude/sidekick/mascots/`, rename it and its
`name` field, and edit the rows: each character is a pixel, `.` is empty, and the
others are keys in `palette`. Adding or deleting a file is all it takes; every
`/sidekick mascot` reads the folders again. To drop a shipped mascot, add a file that
hides it (deleting the shipped file doesn't last, because an update restores it):

```json
{ "format": "sidekick-mascot-1", "name": "owl", "hidden": true }
```

Mascot files may come from a download, so each is checked (size, name, palette, grid,
frame counts) before anything is drawn. A file that fails is skipped, never drawn.

## Keeping the cache warm

The prompt cache lapses a few minutes after its last use, and the next turn then pays
to write the whole conversation again. With `keepCacheWarm` on, Sidekick pings the
cache about 30 seconds before it would lapse while you're away: a tiny fork that
re-reads the conversation at the cache-read rate.

- Set `cacheTtl` to `1h` if your account uses the long cache (default `5m`).
- Pinging stops `keepWarmMaxIdle` minutes (default 30) after your last turn; your next
  turn starts it again. It never pings during a turn or a summary.
- A failed ping stops it until your next turn. `/sidekick status` shows the pings sent,
  the time to the next one, and why it stopped.

Each ping re-reads the whole conversation, so it pays off for short breaks in a session,
not for long absences with a large context.

## Cost

Every fork reads the whole conversation from the cache, so its cost grows as the
context fills. `/sidekick status` shows what each fork read from and wrote to the
cache. To spend less, raise `summaryEvery` or switch to `summaryMode: lite`. A
`lite` summary can't see the rest of the conversation, so it may be less accurate.
