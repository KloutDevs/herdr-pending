// Side panels: one per herdr workspace, always sitting in the workspace's active tab.
//
// herdr runs `follow` on tab/workspace focus changes; it moves each workspace's panel next to the
// pane the user is looking at with `herdr pane move` (the panel process keeps running, so its
// selection and view survive). `ensure` (re)creates missing panels, `startup` rebuilds them after
// a server restart (restored plugin panes come back as plain shells).
use crate::herdr::{self, s, PLUGIN_ID};
use crate::store::{state_dir, DirLock};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

#[derive(Serialize, Deserialize, Default)]
struct Panels {
    /// Turned off by hand with `toggle`. Otherwise panels show up on their own whenever there are pending items.
    #[serde(default)]
    off: bool,
    #[serde(default)]
    panes: BTreeMap<String, String>,
}

/// Open, not snoozed items exist: that's when the panel is worth the space.
fn has_pending() -> bool {
    crate::store::load().items.iter().any(|i| i.is_open() && !crate::logic::is_snoozed(i))
}

/// Closes every panel (tracked or not) and forgets them.
fn close_all(st: &mut Panels) {
    for p in live().iter().filter(|p| herdr::is_panel_label(&p.label) || st.panes.values().any(|id| id == &p.id)) {
        close(&p.id);
    }
    st.panes.clear();
}

/// Shows/moves panels when there is something pending, hides them when there isn't.
fn sync(st: &mut Panels) {
    if st.off || !has_pending() {
        if !st.panes.is_empty() || live().iter().any(|p| herdr::is_panel_label(&p.label)) {
            close_all(st);
        }
        return;
    }
    reconcile(st, true);
}

/// State is kept per herdr session (pane ids differ between sessions); same file name as the TS version.
fn panels_path() -> PathBuf {
    let sock = std::env::var("HERDR_SOCKET_PATH").unwrap_or_else(|_| "default".into());
    let hex: String = Sha1::digest(sock.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    state_dir().join(format!("panels-{}.json", &hex[..8]))
}
fn load() -> Panels {
    fs::read_to_string(panels_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
fn save(p: &Panels) {
    let _ = fs::write(panels_path(), serde_json::to_string_pretty(p).unwrap());
}
fn lock_path() -> PathBuf {
    let mut p = panels_path().into_os_string();
    p.push(".lock");
    PathBuf::from(p)
}
fn lock(give_up: Duration) -> DirLock {
    DirLock::acquire(lock_path(), Duration::from_secs(30), give_up, Duration::from_millis(50), "paneles")
}
fn close(id: &str) {
    herdr::run(&["plugin", "pane", "close", id]);
}

/// Live panes with the fields we need.
struct P {
    id: String,
    ws: String,
    tab: String,
    label: String,
}
fn live() -> Vec<P> {
    herdr::panes(None)
        .iter()
        .map(|p: &Value| P {
            id: s(p, "pane_id").unwrap_or_default(),
            ws: s(p, "workspace_id").unwrap_or_default(),
            tab: s(p, "tab_id").unwrap_or_default(),
            label: s(p, "label").unwrap_or_default(),
        })
        .collect()
}

/// A pane of `tab` to split next to (never a panel).
fn anchor<'a>(panes: &'a [P], tab: &str) -> Option<&'a P> {
    panes.iter().find(|p| p.tab == tab && !herdr::is_panel_label(&p.label))
}

fn pane_id_of(stdout: &str) -> Option<String> {
    let r = serde_json::from_str::<Value>(stdout).ok()?.get("result")?.clone();
    for path in [&["plugin_pane", "pane", "pane_id"][..], &["pane", "pane_id"], &["pane_id"]] {
        let mut v = &r;
        let mut ok = true;
        for k in path {
            match v.get(*k) {
                Some(x) => v = x,
                None => {
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            if let Some(id) = v.as_str() {
                return Some(id.to_string());
            }
        }
    }
    None
}

/// Opens a panel in the workspace's active tab (herdr needs an existing pane to split).
fn open(ws: &herdr::Ws, panes: &[P]) -> Option<String> {
    let target = ws
        .active_tab
        .as_deref()
        .and_then(|t| anchor(panes, t))
        .or_else(|| panes.iter().find(|p| p.ws == ws.id && !herdr::is_panel_label(&p.label)))?;
    let r = herdr::run(&[
        "plugin",
        "pane",
        "open",
        "--plugin",
        PLUGIN_ID,
        "--entrypoint",
        "panel",
        "--placement",
        "split",
        "--direction",
        "right",
        "--target-pane",
        &target.id,
        "--no-focus",
    ]);
    if !r.ok {
        eprintln!("{}", if r.stderr.is_empty() { &r.stdout } else { &r.stderr });
        return None;
    }
    pane_id_of(&r.stdout)
}

/// Brings every workspace's panel into that workspace's active tab, opening missing ones when `create`.
fn reconcile(st: &mut Panels, create: bool) {
    let wss = herdr::workspaces();
    if wss.is_empty() {
        return;
    }
    let mut panes = live();
    st.panes.retain(|ws, id| wss.iter().any(|w| &w.id == ws) && panes.iter().any(|p| &p.id == id));
    for ws in &wss {
        // Adopt an untracked panel (e.g. state file lost) and close duplicates.
        let mine: Vec<String> =
            panes.iter().filter(|p| p.ws == ws.id && herdr::is_panel_label(&p.label)).map(|p| p.id.clone()).collect();
        if !st.panes.contains_key(&ws.id) {
            if let Some(first) = mine.first() {
                st.panes.insert(ws.id.clone(), first.clone());
            }
        }
        let keep = st.panes.get(&ws.id).cloned();
        let mut changed = false;
        for id in mine.iter().filter(|id| Some(*id) != keep.as_ref()) {
            close(id);
            changed = true;
        }
        let Some(tab) = ws.active_tab.as_deref() else { continue };
        match keep {
            None if create => {
                if let Some(id) = open(ws, &panes) {
                    st.panes.insert(ws.id.clone(), id);
                    changed = true;
                }
            }
            None => {}
            Some(id) => {
                let Some(cur) = panes.iter().find(|p| p.id == id) else { continue };
                if cur.tab == tab {
                    continue;
                }
                let Some(target) = anchor(&panes, tab) else { continue }; // tab only has the panel itself (or nothing)
                let r =
                    herdr::run(&["pane", "move", &id, "--tab", tab, "--split", "right", "--target-pane", &target.id]);
                changed = true;
                if r.ok {
                    if let Some(new_id) = pane_id_of(&r.stdout) {
                        st.panes.insert(ws.id.clone(), new_id);
                    }
                } else {
                    eprintln!("no se pudo mover el panel {id}: {}", r.stderr.trim());
                }
            }
        }
        // Only our own calls change the layout here; re-read after them so later ids stay exact.
        if changed {
            panes = live();
        }
    }
}

pub fn ensure(reset: bool) {
    let _l = lock(Duration::from_secs(20));
    let mut st = load();
    // Panes saved before a restart come back as plain shells: close them and start fresh.
    if reset {
        close_all(&mut st);
    }
    sync(&mut st);
    save(&st);
}

/// Event hook (tab/workspace focus, tab closed, and after `pending add/done/rm`):
/// the panel follows the active tab, appears with the first pending item and leaves with the last.
pub fn follow() {
    // Rapid tab switching fires many events; each run reads the current state, so a busy lock can be skipped.
    let Some(_l) =
        DirLock::try_acquire(lock_path(), Duration::from_secs(30), Duration::from_secs(3), Duration::from_millis(50))
    else {
        return;
    };
    let mut st = load();
    sync(&mut st);
    save(&st);
}

/// Runs `follow` in the background so agents calling the CLI don't wait for herdr.
pub fn follow_detached() {
    // Outside herdr there are no panels. With a custom HERDR_PENDING_DIR (tests, demos) the data isn't the one
    // herdr's panels show, so leave them alone; they still update on the next tab switch.
    if std::env::var_os("HERDR_ENV").is_none() && std::env::var_os("HERDR_SOCKET_PATH").is_none()
        || std::env::var_os("HERDR_PENDING_DIR").is_some()
    {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    let _ = std::process::Command::new(exe)
        .arg("follow")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

pub fn toggle() {
    let _l = lock(Duration::from_secs(20));
    let legacy = state_dir().join("panel-pane");
    if let Ok(old) = fs::read_to_string(&legacy) {
        let old = old.trim();
        if !old.is_empty() && live().iter().any(|p| p.id == old) {
            close(old);
        }
        let _ = fs::write(&legacy, "");
    }
    let mut st = load();
    st.off = !st.off;
    if st.off {
        println!("Panel off in every workspace");
    } else if has_pending() {
        println!("Panel on");
    } else {
        println!("Panel on: it will show up when there are pending items");
    }
    sync(&mut st);
    save(&st);
}

pub fn popup() {
    let r = herdr::run(&[
        "plugin",
        "pane",
        "open",
        "--plugin",
        PLUGIN_ID,
        "--entrypoint",
        "popup",
        "--placement",
        "popup",
        "--width",
        "70%",
        "--height",
        "80%",
    ]);
    if !r.ok {
        eprintln!("{}", if r.stderr.is_empty() { r.stdout } else { r.stderr });
        std::process::exit(1);
    }
}
