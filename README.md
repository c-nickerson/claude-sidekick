# Sidekick

A side panel for Claude Code with a pixel-art mascot that keeps you company during a
session. After each turn it shows a short summary of what just happened and what to do
next, nudges you when the context window fills up, and writes a running log of the
session to your project.

This repo is a Claude Code plugin marketplace with one plugin, `sidekick`.

## Install

Requires Claude Code 2.1.322 or newer.

```
/plugin install sidekick --marketplace c-nickerson/claude-sidekick
```

To install it for one project only, run these in that project's folder instead:

```
claude plugin marketplace add c-nickerson/claude-sidekick --scope project
claude plugin install sidekick@sidekick --scope project
```

Then start Claude Code. The pane opens beside the chat when the terminal is at least
144 columns wide; `/sidekick` opens it at any width, and `/sidekick help` lists the
commands.

## Documentation

Everything else (commands, settings, mascots, cost) is in the plugin's
[README](plugins/sidekick/README.md).

## License

MIT. See [LICENSE](LICENSE).
