# Pending panel for the Herdr desktop app

The `pending` inbox as a side panel of the Herdr app, next to Files and Changes. A **Pending**
button in the tab bar shows how many cards wait in the shown space (and how many elsewhere);
`cmd-shift-i` opens the panel. Each card can be answered, closed or snoozed without leaving the window.

Cards come from two places:

- **The inbox.** Everything an agent wrote with `pending add "..."`, read from the store of every
  connected machine (`~/.local/state/herdr-pending/pending.json`). The store is only read here; the
  `pending` command stays its only writer.
- **The agents themselves.** A permission dialog, a menu of options, or a turn that ends asking you
  something (detected by the engine taken from herdr-agent-ask, see `NOTICE`).

## What a card does

| Button | Inbox item | Detected question |
| --- | --- | --- |
| Reply | Sends `About your pending item #N: <text>` to the agent's terminal. The agent answers with `pending reply N`. | Sends the answer into the dialog or as a message. |
| Done / Snooze | Runs `pending done N` / `pending snooze N` on the machine that holds the store. | n/a |
| Open terminal | Focuses the agent. | Same. |
| Dismiss | Hides the card here; the item stays open in the inbox. | Same. |

Every answer is appended to `~/.config/herdr-app/decisions/<space>.md`.

## Install

Needs the Herdr desktop app 0.1.21 or later (its tab bar, `mods/sheet-tabs`) and Node 18+.

```sh
node install.mjs                # copies the mods, adds a `pending` layout, binds cmd-shift-i
node install.mjs --no-switch    # same, without changing the shown layout
node install.mjs --uninstall
```

The installer never edits your layout: it clones the one you use as `pending`, and builds the tab bar
from a patched copy of Herdr's own (`patch-sheet-tabs.mjs`). If an app update moves something the patch
relies on, it stops and says which anchor, and installs nothing. `ctrl-shift-l` switches layouts.

## Which agent gets a reply

An inbox item records the folder its agent ran in. The panel answers only when exactly one live
terminal of that machine is in that folder (two agents in one folder are told apart by their program,
claude or jcode). Otherwise the card says so and has no Reply button: an answer must never reach the
wrong agent. Recording `HC_TERMINAL_ID` in `pending add` would remove the ambiguity; it needs a change
in the Rust CLI.

## Privacy and cost of detection

For a turn that ends with a question mark, the engine asks a small model (`claude -p`, Haiku; else
`codex exec`) whether the agent is waiting on you. That sends the agent's last message to Anthropic
through your own Claude Code login. `~/.config/herdr-app/pending-app.json`:

```json
{ "label": "Pending", "classify": "auto", "trailing_questions": true, "pending": true, "toast": false, "debug": false }
```

`"trailing_questions": false` keeps detection to dialogs only; `"classify": "off"` never calls a model;
`"pending": false` turns the inbox source off.

## Tests

`npm test` (Node, no app needed) covers the store reader, the terminal matching, the sync, the answer
paths and the tab-bar patch (against the copy of `sheet-tabs` installed here). `sh scripts/check-mods.sh`
loads both installed mods in the app's checker.
