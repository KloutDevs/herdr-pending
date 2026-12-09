// herdr-pending: shared pending inbox. Agents add/done/rm items with the CLI, the human reads and
// edits them in a side panel that follows the active tab of every herdr workspace.
mod dates;
mod herdr;
mod logic;
mod ops;
mod panel;
mod panels;
mod store;

use logic::{cmp, is_snoozed, line, similar};
use std::process::exit;
use store::{From, Item};

const USAGE: &str = "Usage: pending <command>
  add [--urgent] [--blocking] [--review] [--until DATE] [--force] \"text\"
        Write down a pending item for the user (prints its id).
        If a nearly identical open item exists in the same workspace, no new one is created; --force creates it anyway.
        --review: not a decision, something the user should look at (a page, a diff, a result...).
        --blocking: you are waiting; herdr tells you when the user resolves it.
        DATE: today, tomorrow, +3d, monday..sunday, 2026-12-31 or 31/12
  list [--all|--done|--json] [--ws NAME] [--agent NAME]
  done <id...> [--note \"text\"]   Mark as done (agents read the note with list --done)
  reopen <id...>                  Open again
  rm <id...>                      Remove (kept in the history)
  clear --done                    Archive all done items
  history [--limit N]             Archived items
  restore <id...>                 Bring back from the history
  reply <id> \"text\" [--done|--snooze|--rm]
                                  (agents) Short answer to what the user asked on that item, and what happens to it:
                                  --done resolved by this answer, --snooze postponed, --rm no longer applies;
                                  no flag = still open, waiting on the user
  snooze <id> [DATE]              Hide until DATE (default tomorrow 08:00)
  clear --stale                   Archive open undated items older than 7 days
  status [--all]                  One line for the herdr status bar (items of this workspace)
  jump                            Go to the most important item (switches workspace)
  init                            Check that everything is installed and configured
  panel                           Interactive panel in this terminal
  toggle                          Turn the side panel off/on (on: it shows up by itself while there are items)
  ensure                          Show or hide the panels depending on whether there are items
  follow                          Move each workspace's panel to its active tab (herdr runs it on tab switches)
  popup                           Open the items in a floating window (works in any workspace)";

fn usage() -> ! {
    eprintln!("{USAGE}");
    exit(2)
}

fn take_flag(a: &mut Vec<String>, name: &str) -> bool {
    match a.iter().position(|x| x == name) {
        Some(i) => {
            a.remove(i);
            true
        }
        None => false,
    }
}
fn take_opt(a: &mut Vec<String>, name: &str) -> Option<String> {
    let i = a.iter().position(|x| x == name)?;
    a.remove(i);
    (i < a.len()).then(|| a.remove(i))
}
fn ids(a: &[String]) -> Vec<u64> {
    a.iter().filter_map(|x| x.parse().ok()).collect()
}
fn joined(msgs: Vec<String>) -> String {
    let m: Vec<String> = msgs.into_iter().filter(|s| !s.is_empty()).collect();
    if m.is_empty() {
        String::new()
    } else {
        format!(" · {}", m.join(", "))
    }
}

fn open_items() -> Vec<Item> {
    store::load().items.into_iter().filter(|i| i.is_open() && !is_snoozed(i)).collect()
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        usage();
    }
    let cmd = args.remove(0);
    let mut rest = args;
    match cmd.as_str() {
        "add" => {
            let urgent = take_flag(&mut rest, "--urgent");
            let blocking = take_flag(&mut rest, "--blocking");
            let review = take_flag(&mut rest, "--review");
            let force = take_flag(&mut rest, "--force");
            let until = take_opt(&mut rest, "--until");
            let text = rest.join(" ").trim().to_string();
            if text.is_empty() {
                usage();
            }
            let org = From::Agent(herdr::detect_origin());
            if !force {
                if let Some(dup) = store::load()
                    .items
                    .iter()
                    .find(|i| i.is_open() && similar(&i.text, &text) && i.from.ws_name() == org.ws_name())
                {
                    println!("{}", dup.id);
                    eprintln!(
                        "Item #{} is almost identical; no new one was created (use --force if it is different).",
                        dup.id
                    );
                    return;
                }
            }
            let due = until.map(|u| {
                dates::parse_due(&u).unwrap_or_else(|| {
                    eprintln!("Invalid date: {u}");
                    exit(2)
                })
            });
            let it = ops::add_item(text.clone(), org, urgent, blocking, review, due);
            herdr::notify(
                if urgent || blocking { "Urgent pending item" } else { "New pending item" },
                &format!("{text} ({})", it.from.label()),
                urgent || blocking,
            );
            println!("{}", it.id);
            panels::follow_detached();
            if blocking {
                eprintln!("Blocking item: wait for the answer; herdr will tell you when the user resolves it.");
            }
        }
        "list" => {
            let json = take_flag(&mut rest, "--json");
            let all = take_flag(&mut rest, "--all");
            let only_done = take_flag(&mut rest, "--done");
            let ws = take_opt(&mut rest, "--ws");
            let agent = take_opt(&mut rest, "--agent");
            let mut items: Vec<Item> = store::load()
                .items
                .into_iter()
                .filter(|i| all || if only_done { i.status == "done" } else { i.is_open() && !is_snoozed(i) })
                .collect();
            if let Some(ws) = ws {
                items.retain(|i| i.from.ws_name().to_lowercase() == ws.to_lowercase());
            }
            if let Some(a) = agent {
                items.retain(|i| i.from.agent() == Some(a.as_str()));
            }
            items.sort_by(cmp);
            if json {
                println!("{}", serde_json::to_string_pretty(&items).unwrap());
                return;
            }
            if items.is_empty() {
                println!("No pending items.");
                return;
            }
            for i in &items {
                println!("{}", line(i));
            }
        }
        "done" => {
            let note = take_opt(&mut rest, "--note");
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            let hit = ops::close_items(&want, false, note.as_deref());
            let msgs = hit.iter().map(|i| herdr::wake_agent(i, "resuelto", note.as_deref())).collect();
            println!("{} updated{}", hit.len(), joined(msgs));
            panels::follow_detached();
        }
        "reopen" => {
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            println!("{} updated", ops::reopen(&want));
        }
        "rm" => {
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            let hit = ops::close_items(&want, true, None);
            let msgs = hit.iter().map(|i| herdr::wake_agent(i, "descartado", None)).collect();
            println!("{} removed (kept in the history){}", hit.len(), joined(msgs));
            panels::follow_detached();
        }
        "reply" => {
            if rest.is_empty() {
                usage();
            }
            let id: u64 = rest.remove(0).parse().unwrap_or_else(|_| usage());
            let done = take_flag(&mut rest, "--done");
            let snooze = take_flag(&mut rest, "--snooze");
            let rm = take_flag(&mut rest, "--rm");
            let text = rest.join(" ").trim().to_string();
            if text.is_empty() || [done, snooze, rm].iter().filter(|x| **x).count() > 1 {
                usage();
            }
            let short: String = text.chars().take(400).collect();
            match ops::add_thread(id, "agent", &short) {
                Some(_) => {
                    let what = if done {
                        ops::close_items(&[id], false, Some(&short));
                        ", marked done"
                    } else if snooze {
                        ops::snooze(&[id], Some(dates::tomorrow_morning()));
                        ", snoozed until tomorrow 08:00"
                    } else if rm {
                        ops::close_items(&[id], true, None);
                        ", removed (kept in the history)"
                    } else {
                        ", still open"
                    };
                    println!("reply saved{what}");
                    panels::follow_detached();
                }
                None => println!("No item #{id}"),
            }
        }
        "snooze" => {
            if rest.is_empty() {
                usage();
            }
            let id: u64 = rest.remove(0).parse().unwrap_or_else(|_| usage());
            let until = if rest.is_empty() {
                dates::tomorrow_morning()
            } else {
                let d = dates::parse_due(&rest.join(" ")).unwrap_or_else(|| {
                    eprintln!("Invalid date");
                    exit(2)
                });
                dates::morning_of(&d)
            };
            println!(
                "{} snoozed until {} UTC",
                ops::snooze(&[id], Some(until.clone())),
                until.get(..16).unwrap_or(&until).replace('T', " ")
            );
        }
        "status" => status(take_flag(&mut rest, "--all")),
        "jump" => jump(),
        "init" => init(),
        "clear" => {
            if take_flag(&mut rest, "--stale") {
                println!("{} archived as old (> {} days, no date)", ops::archive_stale(), dates::EXPIRE_DAYS);
                return;
            }
            if !take_flag(&mut rest, "--done") {
                usage();
            }
            println!("{} archived", ops::archive_done());
        }
        "history" => {
            let limit: usize = take_opt(&mut rest, "--limit").and_then(|x| x.parse().ok()).unwrap_or(30);
            let mut arch = store::load().archive;
            arch.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
            arch.truncate(limit);
            if arch.is_empty() {
                println!("History is empty.");
                return;
            }
            for i in &arch {
                let mark = match i.closed_as.as_deref() {
                    Some("removed") => "[-]",
                    Some("stale") => "[~]",
                    _ => "[x]",
                };
                let l = line(i);
                // Replace the "[.]" mark of the first line.
                let l = match l.find('[') {
                    Some(p) if l[p..].chars().nth(2) == Some(']') => {
                        let end = p + l[p..].char_indices().nth(3).map_or(l.len() - p, |x| x.0);
                        format!("{}{}{}", &l[..p], mark, &l[end..])
                    }
                    _ => l,
                };
                println!("{l}  · {}", i.archived_at.as_deref().and_then(|a| a.get(..10)).unwrap_or(""));
            }
        }
        "restore" => {
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            println!("{} restored", ops::restore(&want));
            panels::follow_detached();
        }
        "toggle" => panels::toggle(),
        "ensure" => panels::ensure(false),
        "startup" => panels::ensure(true),
        "follow" => panels::follow(),
        "popup" => panels::popup(),
        "panel" => panel::run(),
        _ => usage(),
    }
}

/// One short line for tab_bar_right. Plain text only: herdr strips colors from command output.
fn status(all: bool) {
    let items = open_items();
    if items.is_empty() {
        return;
    }
    let here = if all { None } else { herdr::active_workspace() };
    let urgent = items.iter().filter(|i| i.is_urgent()).count();
    let mine = here.as_ref().map(|h| items.iter().filter(|i| i.from.ws_name() == h.label).count());
    println!(
        "pend {}{}{}",
        mine.map(|m| format!("{m}/")).unwrap_or_default(),
        items.len(),
        if urgent > 0 { format!(" ▲{urgent}") } else { String::new() }
    );
}

fn jump() {
    let mut items: Vec<Item> = open_items().into_iter().filter(|i| i.from.pane().is_some()).collect();
    items.sort_by(cmp);
    let Some(it) = items.first() else {
        println!("No items with an origin session.");
        return;
    };
    let err = herdr::focus_item(it);
    if err.is_empty() {
        println!("Went to item #{} ({})", it.id, it.from.ws_name());
    } else {
        println!("{err}");
    }
}

fn init() {
    let ok = |good: bool, label: &str, hint: &str| {
        println!(
            "{} {label}{}",
            if good { "✓" } else { "✗" },
            if good || hint.is_empty() { String::new() } else { format!("  → {hint}") }
        )
    };
    let has = |c: &str| {
        std::process::Command::new("sh")
            .args(["-c", &format!("command -v {c}")])
            .output()
            .is_ok_and(|o| o.status.success())
    };
    let home = std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    let read = |p: std::path::PathBuf| std::fs::read_to_string(p).unwrap_or_default();
    let cfg = read(home.join(".config/herdr/config.toml"));
    ok(has(&herdr::bin()), "herdr available", "");
    ok(has("pending"), "`pending` command in the PATH", "ln -s <repo>/pending ~/.local/bin/pending");
    ok(
        herdr::run(&["plugin", "list"]).stdout.contains(herdr::PLUGIN_ID),
        "klout.pending plugin installed in herdr",
        "herdr plugin link <repo>",
    );
    ok(
        read(home.join(".claude/CLAUDE.md")).to_lowercase().contains("pending"),
        "agent instructions in ~/.claude/CLAUDE.md",
        "see README: «Install» (instructions for your agents)",
    );
    ok(cfg.contains(herdr::PLUGIN_ID), "keyboard shortcuts in config.toml", "see README: «Shortcuts and status bar»");
    ok(cfg.contains("pending status"), "herdr status bar entry (optional)", "see README: «Shortcuts and status bar»");
    ok(store::data_path().exists(), "item data exists (created on the first add)", "");
}
