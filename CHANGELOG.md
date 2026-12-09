# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added
- English README (the Spanish one moved to `README.es.md`), architecture notes, contributing guide, code of conduct, security policy, issue/PR templates and CI.
- Unit tests for dates, ordering, duplicate detection, inline syntax and the file format.
- `scripts/screenshots.py` to regenerate the screenshots from demo data.

### Added
- `pending add --review` for items that are not decisions but things the user should look at; shown as `◆ review`.
- `pending reply` takes `--done`, `--snooze` or `--rm`, and the message sent to agents asks them to choose, so answered items no longer stay open by inertia.

### Changed
- The whole interface (panel, CLI output, messages to agents, plugin titles) is now in English. Dates accept English and Spanish words. The agent protocol message is now «About your pending item #N»: update your agent instructions. The panel label is `Pending`; old `Pendientes` panes are still recognised.

### Fixed
- CLI calls with a custom `HERDR_PENDING_DIR` (tests, demos) no longer close or open the real panels.

## [0.5.0] - 2026-12-09

### Changed
- Rewritten in Rust. Same commands, keys, colors and `pending.json` format as the TypeScript version; Bun is no longer needed.
- The panel shows up on its own whenever there are open items and closes when there are none. `toggle` now only turns it off or back on.

### Added
- The panel follows you: on `tab.focused`, `workspace.focused` and `tab.closed` it is moved to the active tab of each workspace with `herdr pane move`, keeping its state.
- `pending follow` command. `add`, `done`, `rm` and `restore` trigger it in the background.
- Duplicate panels are closed and missing ones reopened automatically.

## [0.4.0]

### Added
- Per-workspace views ordered by importance, reply threads with agents, snooze, undo, duplicate detection, `status`, `jump` and `init`.

## [0.3.0]

### Added
- One panel per workspace kept across restarts, floating popup.

[Unreleased]: https://github.com/KloutDevs/herdr-pending/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/KloutDevs/herdr-pending/releases/tag/v0.5.0
