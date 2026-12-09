# herdr-pending

**English** · [Español](README.es.md)

[![CI](https://github.com/KloutDevs/herdr-pending/actions/workflows/ci.yml/badge.svg)](https://github.com/KloutDevs/herdr-pending/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A pending-items inbox for [herdr](https://herdr.dev). Your coding agents write down what they need from you with a tiny CLI (`pending add "..."`), and a side panel shows you everything, sorted by what matters, in every workspace and every tab.

![The panel next to an agent session](docs/screenshots/panel-context.png)

- **One inbox for all your agents.** Claude Code, Codex, opencode or anything that can run a shell command.
- **Shows up on its own.** The panel appears when there is something pending, disappears when there isn't, and follows you to whatever tab or workspace you switch to.
- **Answers go back to the agent.** Reply from the panel and herdr delivers it to the session that asked. Agents that are blocked waiting on you are woken up when you resolve their item.
- **Local and small.** One JSON file, one Rust binary, no daemon, no network.

## Contents

- [Install](#install)
- [How it behaves](#how-it-behaves)
- [The panel](#the-panel)
- [The `pending` command](#the-pending-command)
- [Shortcuts and status bar](#shortcuts-and-status-bar)
- [Configuration](#configuration)
- [How it works](docs/architecture.md)
- [Contributing](CONTRIBUTING.md)

## Install

Requirements: herdr ≥ 0.9, Linux or macOS, and a Rust toolchain (`cargo`). The binary is built the first time the plugin runs (about 20 s); after that every call is a few milliseconds.

```bash
herdr plugin install KloutDevs/herdr-pending
```

Give your agents the `pending` command by linking it into your `PATH` (`herdr plugin list` prints the plugin directory):

```bash
ln -s <plugin-dir>/pending ~/.local/bin/pending
pending init   # checks that everything is in place
```

Then tell your agents when to use it. Add something like this to their instructions (`CLAUDE.md`, `AGENTS.md`…):

> When something needs an action or decision from the user, write it down with `pending add "..."` (one actionable line; `--urgent` if it blocks your work, `--blocking` if you must wait for the answer). For things the user should look at (a page, a diff, a report) use `pending add --review "Look at X: <link>"`. When it no longer applies, remove it with `pending rm <id>`. If you get a message starting with «About your pending item #N», answer only with `pending reply N "short answer"` plus one flag: `--done` if it settles the item, `--snooze` if postponed, `--rm` if it no longer applies, no flag only if you still need something from the user.

### From source

```bash
git clone https://github.com/KloutDevs/herdr-pending
cd herdr-pending
cargo build --release
herdr plugin link .
ln -s "$PWD/pending" ~/.local/bin/pending
```

## How it behaves

There is nothing to turn on. With the plugin installed:

- **The panel appears when there are open items** (not snoozed) and closes when the last one is gone. `pending add`, `done`, `rm` and `restore` update it right away.
- **One panel per workspace, always in the tab you are looking at.** On every tab or workspace switch herdr runs `pending follow`, which moves the panel next to the active tab with `herdr pane move`. The panel process is kept, so your selection and view survive the move.
- **Self-healing.** If you close a panel (or the tab it was in) it comes back on the next tab switch. After a herdr server restart the panels are rebuilt.
- **Per session.** Named herdr sessions keep their own panel state; the items are shared.

To turn the panel off completely (and back on):

```bash
herdr plugin action invoke klout.pending.toggle
```

There is also a floating window that works anywhere without a side panel: `herdr plugin action invoke klout.pending.popup` (`q` closes it).

## The panel

![All workspaces](docs/screenshots/panel-all.png)

It opens on the items of **its own workspace**, ordered by importance: urgent, overdue or due today, blocking an agent, due soon, and the rest. The tabs on top let you look at other workspaces (or `All`) without leaving yours.

| Key | Action |
|---|---|
| `Tab` / `→` · `Shift+Tab` / `←` (`l` `h`) | Next / previous workspace |
| `1`-`9` · `0` | Jump to tab N · all workspaces |
| `j` `k` / arrows | Move |
| `Enter` | Go to the agent session that wrote the item |
| `r` | Reply: sent to the agent, which answers with **one line** shown under the item |
| `d` | Done / reopen |
| `n` | Done with a note for the agent |
| `z` | Snooze until tomorrow 08:00 (`z` again to undo) · `Z` shows snoozed items |
| `u` | Undo the last done / remove / snooze |
| `x` | Remove (kept in the history) |
| `a` | New item. `!` at the start means urgent, `@date` sets a due date: `!Review the PR @tomorrow` |
| `!` | Toggle urgent |
| `t` | Hide / show done items |
| `c` | Archive all done items |
| `v` | History (`u` restores the selected item) |
| `q` | Quit |

![Replying to an agent](docs/screenshots/panel-reply.png)

Colors: every workspace gets a stable color; `▲` red is urgent, `✓` green is done, `⏾` snoozed; age turns orange after 2 days; due dates are red (overdue), yellow (today), orange (tomorrow) or blue-grey; `⏸ blocking` means an agent is waiting; `stale?` flags undated items open for more than 7 days. Needs a 256-color terminal.

When an agent writes something almost identical to an open item of the same workspace, no duplicate is created (`--force` overrides).

## The `pending` command

```
pending add [--urgent] [--blocking] [--review] [--until DATE] [--force] "text"   # prints the id
pending list [--all|--done|--json] [--ws NAME] [--agent NAME]
pending done <id...> [--note "text"]
pending reopen <id...>
pending rm <id...>               # kept in the history
pending reply <id> "text" [--done|--snooze|--rm]   # agent's one-line answer + what happens to the item
pending snooze <id> [DATE]
pending clear --done | --stale   # archive done items / open undated items older than 7 days
pending history [--limit N]
pending restore <id...>
pending status [--all]           # one line for the herdr status bar
pending jump                     # focus the agent behind the most important item
pending init                     # check the installation
```

- `DATE`: `today`, `tomorrow`, `+3d`, `monday`…`sunday`, `2026-12-31` or `31/12` (the Spanish words `hoy`, `mañana`, `lunes`… also work).
- `--review`: not a decision but something for you to look at (a page, a diff, a report). Shown with `◆ review`.
- `pending reply`: the agent chooses what happens to the item: `--done` (settled), `--snooze` (postponed), `--rm` (no longer applies); no flag leaves it open because it still needs something from you.
- `--blocking`: the agent waits. When you resolve or remove the item, herdr sends it a prompt (`herdr agent prompt`) with your note so it can continue.
- Adding an item shows a herdr notification (with sound if urgent or blocking).
- Every item records who wrote it (workspace, agent and pane) from the herdr environment.

Plugin-internal commands: `panel`, `follow`, `ensure`, `startup`, `toggle`, `popup`.

## Shortcuts and status bar

In `~/.config/herdr/config.toml` (then `herdr server reload-config`). `prefix+p` and `prefix+o` are taken by herdr, so these use `i` and `u`:

```toml
[[keys.command]]
key = "prefix+i"
type = "plugin_action"
command = "klout.pending.popup"
description = "pending items (floating)"

[[keys.command]]
key = "prefix+u"
type = "plugin_action"
command = "klout.pending.jump"
description = "go to the most important pending item"

[ui]
tab_bar_right = [
  { type = "command", command = "pending status", interval_seconds = 5, timeout_seconds = 2 },
]
```

`pending status` prints something like `pend 2/16 ▲1`: items of this workspace / total, urgent.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `HERDR_PENDING_DIR` | `~/.local/state/herdr-pending` | Where `pending.json` and the panel state live. Set it in herdr's environment too; when it is set, CLI calls don't move the panels (handy for tests) |
| `PENDING_TZ` | `America/Managua` | Time zone for "today", due dates and snoozing (any IANA name) |
| `PENDING_NOTIFY` | `1` | `0` disables herdr notifications on `add` |

Concurrent writes from many agents are safe: every change takes a directory lock and replaces the file atomically.

## Uninstall

```bash
herdr plugin uninstall klout.pending   # or: herdr plugin unlink klout.pending
rm ~/.local/bin/pending
```

Your items stay in `~/.local/state/herdr-pending/` until you delete that folder.

## License

[MIT](LICENSE)
