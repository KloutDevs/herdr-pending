# Contributing

Thanks for helping. herdr-pending is small on purpose; the best contributions keep it that way.

## Ground rules

- Open an issue before large changes so we can agree on the approach.
- Keep the file format compatible. `pending.json` is shared by every agent and by older versions; add optional fields, never rename or repurpose existing ones.
- Agents call the CLI constantly. Keep commands fast and their output short and stable (other tools parse `pending add` → id and `pending list --json`).
- No new runtime services, daemons or network calls.

## Development setup

You need a Rust toolchain (stable) and, for manual testing, [herdr](https://herdr.dev) ≥ 0.9.

```bash
git clone https://github.com/KloutDevs/herdr-pending
cd herdr-pending
cargo build --release
herdr plugin link .                 # use your checkout as the installed plugin
ln -s "$PWD/pending" ~/.local/bin/pending
```

The `./pending` wrapper rebuilds automatically when `src/` changes, so after editing you can just run `pending …` or switch tabs in herdr.

Test against throwaway data so you never touch your real items:

```bash
export HERDR_PENDING_DIR=$(mktemp -d)
pending add --urgent "try me" && pending list
```

The panel works outside herdr too (it falls back to the `All` view): `HERDR_PENDING_DIR=… pending panel`.

## Before you open a pull request

```bash
cargo fmt --all
cargo clippy --all-targets -- -D warnings
cargo test
```

CI runs the same three commands on Linux and macOS.

If you change what the panel looks like, regenerate the screenshots (uses demo data, needs `script` and Chrome/Chromium):

```bash
cargo build --release && python3 scripts/screenshots.py
```

## Where things are

See [docs/architecture.md](docs/architecture.md) for the module map, the files on disk and how the panel follows the active tab.

## Commit messages

Short imperative subject with a type prefix, for example `feat: snooze until a given hour`, `fix(panel): keep selection after a move`, `docs: …`. Explain the why in the body when it isn't obvious.

## Translations

The UI and CLI are in English. A Spanish README lives in `README.es.md`; keep it in sync when you can. If you want to localize the interface itself, open an issue first: the plan is a single string table selected by `PENDING_LANG`, keeping the agent protocol message («About your pending item #N») stable.

## Reporting bugs

Use the bug report template. Include `herdr --version`, your OS, `pending init` output and, if it is about the panel moving, the output of `herdr plugin log` around the problem.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By participating you agree to uphold it.
