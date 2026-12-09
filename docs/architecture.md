# How it works

This document is for contributors. It explains the moving parts, the files on disk and how the panel finds its way to the tab you are looking at.

```mermaid
flowchart LR
    A[Agent session] -- "pending add/done/rm" --> CLI[herdr-pending binary]
    CLI -- "lock + atomic write" --> J[(pending.json)]
    CLI -- "spawn follow" --> F[follow]
    H[herdr server] -- "tab.focused, workspace.focused,<br/>tab.closed, workspace.created, startup" --> F
    F -- "pane list / pane move /<br/>plugin pane open/close" --> H
    P[Panel process<br/>one per workspace] -- "polls mtime every 500 ms" --> J
    P -- "agent prompt / agent focus" --> H
```

## Pieces

Everything is one binary (`target/release/herdr-pending`) started through the `./pending` shell wrapper, which builds it on first use or when the sources are newer than the binary. herdr runs the wrapper for every plugin action, event and pane (see `herdr-plugin.toml`).

| Module | Role |
|---|---|
| `src/main.rs` | CLI parsing and the agent-facing commands (`add`, `list`, `done`, …), `status`, `jump`, `init` |
| `src/store.rs` | Data model, `pending.json` load/save, the cross-process directory lock |
| `src/ops.rs` | Mutations shared by the CLI and the panel (close, archive, restore, snooze, thread…) |
| `src/logic.rs` | Importance order, snoozed/expired checks, near-duplicate detection, plain-text lines |
| `src/dates.rs` | Day arithmetic in the user's time zone, due-date parsing and labels |
| `src/herdr.rs` | Thin wrapper around the `herdr` CLI (5 s timeout), notifications, prompting agents |
| `src/panels.rs` | Where panels live: `follow`, `ensure`, `startup`, `toggle`, `popup` |
| `src/panel.rs` | The interactive TUI (crossterm raw mode, hand-written ANSI rendering) |

## Data on disk

`$HERDR_PENDING_DIR` (default `~/.local/state/herdr-pending/`):

- `pending.json`: `{ version: 2, nextId, items: [...], archive: [...] }`. Items use camelCase keys (`createdAt`, `snoozeUntil`, `closedAs`…); `from` is either `"user"` or `{ pane, workspace, workspaceLabel, agent, cwd }`. Unknown keys are preserved, so newer versions can add fields without breaking older ones.
- `lock/`: directory lock taken for every write (`mkdir` is atomic). A lock older than 10 s is considered stale. Writes go to a temp file and are renamed into place.
- `panels-<sha1(socket)[..8]>.json`: per herdr session, `{ off, panes: { workspace_id: pane_id } }`. Guarded by `panels-….json.lock/`.

## How the panel follows you

herdr can't pin a pane to "whatever tab is visible", so the plugin keeps one panel pane per workspace and moves it.

1. herdr fires `tab.focused`, `workspace.focused` or `tab.closed`, and runs `./pending follow`. The CLI also spawns `follow` in the background after `add`, `done`, `rm` and `restore`.
2. `follow` takes the panel lock without waiting long (fast tab switching produces bursts of events; a skipped run is fine because the next one reads the current state anyway).
3. If the panel is turned off, or there are no open unsnoozed items, it closes every panel and stops.
4. Otherwise, for every workspace (one `workspace list` and one `pane list` call):
   - forget recorded panes that no longer exist, adopt an untracked `Pendientes` pane, close duplicates;
   - if the workspace has no panel, open one with `herdr plugin pane open … --placement split --target-pane <pane in the active tab> --no-focus`;
   - if the panel is in another tab, `herdr pane move <panel> --tab <active> --split right --target-pane <pane>`. `pane move` keeps the process and does not steal focus, so the panel keeps its state.
5. The new pane ids are saved.

`startup` (server start) closes every pane labelled `Pendientes` first, because herdr restores plugin panes as plain shells after a restart.

The floating popup uses a different title (`Pendientes (flotante)`) so it is never mistaken for a side panel.

## The panel process

`pending panel` runs inside the pane. It reads its home workspace from `HERDR_WORKSPACE_ID`, redraws when `pending.json` changes (mtime polled every 500 ms) or the terminal is resized, and once a minute to refresh relative ages. Every action goes through `ops.rs`, so the CLI and the panel never disagree about the file.

## Talking to agents

- `herdr agent prompt <pane> <text>` delivers replies (`r`) and wakes blocked agents (`d`, `n`, `x`).
- `herdr agent focus <pane>` jumps to the agent (`Enter`, `pending jump`).
- Agents answer with `pending reply <id> "..."`, which lands in the item's `thread` instead of in the conversation.
