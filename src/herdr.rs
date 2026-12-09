// Talking to herdr through its CLI (same calls the TypeScript version made).
use crate::store::{From, Item, Origin};
use serde_json::Value;
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const PLUGIN_ID: &str = "klout.pending";
pub const PANEL_LABEL: &str = "Pendientes";

pub fn bin() -> String {
    std::env::var("HERDR_BIN_PATH").unwrap_or_else(|_| "herdr".into())
}

pub struct Out {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

/// Runs herdr with a 5 s timeout so a stuck server never hangs an agent or the panel.
pub fn run(args: &[&str]) -> Out {
    let child =
        Command::new(bin()).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let Ok(mut child) = child else {
        return Out { ok: false, stdout: String::new(), stderr: "herdr no encontrado".into() };
    };
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let t1 = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = so.read_to_string(&mut s);
        s
    });
    let t2 = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = se.read_to_string(&mut s);
        s
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) if start.elapsed() < Duration::from_secs(5) => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    Out {
        ok: status.is_some_and(|s| s.success()),
        stdout: t1.join().unwrap_or_default(),
        stderr: t2.join().unwrap_or_default(),
    }
}

/// `result` field of a successful JSON response.
pub fn json(args: &[&str]) -> Option<Value> {
    let r = run(args);
    if !r.ok {
        return None;
    }
    serde_json::from_str::<Value>(&r.stdout).ok()?.get("result").cloned()
}

pub fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(String::from)
}

#[derive(Clone, Debug)]
pub struct Ws {
    pub id: String,
    pub label: String,
    pub focused: bool,
    pub active_tab: Option<String>,
}

pub fn workspaces() -> Vec<Ws> {
    json(&["workspace", "list"])
        .and_then(|r| r.get("workspaces").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .map(|w| Ws {
            id: s(w, "workspace_id").unwrap_or_default(),
            label: s(w, "label").unwrap_or_default(),
            focused: w.get("focused").and_then(Value::as_bool).unwrap_or(false),
            active_tab: s(w, "active_tab_id"),
        })
        .collect()
}

pub fn panes(workspace: Option<&str>) -> Vec<Value> {
    let mut args = vec!["pane", "list"];
    if let Some(w) = workspace {
        args.extend(["--workspace", w]);
    }
    json(&args).and_then(|r| r.get("panes").and_then(Value::as_array).cloned()).unwrap_or_default()
}

/// Workspace the user is looking at (env of the caller, else the focused one).
pub fn active_workspace() -> Option<Ws> {
    let list = workspaces();
    let id = std::env::var("HERDR_ACTIVE_WORKSPACE_ID").or_else(|_| std::env::var("HERDR_WORKSPACE_ID")).ok();
    list.iter().find(|w| Some(&w.id) == id.as_ref()).or_else(|| list.iter().find(|w| w.focused)).cloned()
}

pub fn detect_origin() -> Origin {
    let mut o = Origin { cwd: std::env::current_dir().ok().map(|p| p.display().to_string()), ..Default::default() };
    if std::env::var_os("HERDR_PANE_ID").is_none() {
        return o;
    }
    if let Some(p) = json(&["pane", "current", "--current"]).and_then(|r| r.get("pane").cloned()) {
        o.pane = s(&p, "pane_id");
        o.workspace = s(&p, "workspace_id");
        o.agent = s(&p, "agent");
        if let Some(c) = s(&p, "cwd") {
            o.cwd = Some(c);
        }
    }
    if let Some(w) = workspaces().into_iter().find(|w| Some(&w.id) == o.workspace.as_ref()) {
        o.workspace_label = Some(w.label);
    }
    o
}

pub fn notify(title: &str, body: &str, urgent: bool) {
    if std::env::var("PENDING_NOTIFY").as_deref() == Ok("0") || std::env::var_os("HERDR_ENV").is_none() {
        return;
    }
    run(&[
        "notification",
        "show",
        title,
        "--body",
        body,
        "--position",
        "bottom-right",
        "--sound",
        if urgent { "request" } else { "none" },
    ]);
}

/// Tells the agent that was waiting on a blocking item that the user answered. Returns a short status for the UI.
pub fn wake_agent(item: &Item, verdict: &str, note: Option<&str>) -> String {
    let Some(pane) = item.from.pane() else { return String::new() };
    if !item.blocking {
        return String::new();
    }
    if std::env::var("HERDR_PANE_ID").ok().as_deref() == Some(pane) {
        return String::new();
    } // the agent itself closed it
    let msg = format!(
        "El usuario marcó como {verdict} tu pendiente #{}: \"{}\".{} Puedes continuar.",
        item.id,
        item.text,
        note.map(|n| format!(" Nota: {n}")).unwrap_or_default()
    );
    if run(&["agent", "prompt", pane, &msg]).ok {
        "agente avisado".into()
    } else {
        "no se pudo avisar al agente".into()
    }
}

/// Sends the user's reply to the agent that owns the item and asks for a one-line answer through `pending reply`.
pub fn ask_agent(item: &Item, text: &str) -> String {
    let Some(pane) = item.from.pane() else { return "Este pendiente no tiene sesión de origen".into() };
    let msg = format!("Sobre tu pendiente #{} (\"{}\"), el usuario responde: {text}\nContesta SOLO con una línea ejecutando: pending reply {} \"tu respuesta breve\" (no escribas más en la conversación) y sigue con tu trabajo.", item.id, item.text, item.id);
    if run(&["agent", "prompt", pane, &msg]).ok {
        "enviado al agente".into()
    } else {
        "no se pudo enviar (¿la sesión se cerró?)".into()
    }
}

pub fn focus_item(it: &Item) -> String {
    let From::Agent(o) = &it.from else { return "Este pendiente no tiene sesión de origen".into() };
    let Some(pane) = &o.pane else { return "Este pendiente no tiene sesión de origen".into() };
    if let Some(w) = &o.workspace {
        run(&["workspace", "focus", w]);
    }
    if run(&["agent", "focus", pane]).ok {
        String::new()
    } else {
        "No se pudo ir (¿la sesión se cerró?)".into()
    }
}
