// Interactive panel (side pane or popup). Same keys, colors and layout as the TypeScript version.
use crate::dates::{self, short_local};
use crate::herdr;
use crate::logic::{cmp, is_expired, is_snoozed, tier};
use crate::ops;
use crate::store::{self, data_path, From, Item};
use crossterm::event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use crossterm::terminal;
use std::collections::HashMap;
use std::io::{IsTerminal, Write};
use std::time::{Duration, Instant, SystemTime};

const E: &str = "\x1b[";
fn c(code: &str, s: &str) -> String {
    format!("{E}{code}m{s}{E}0m")
}
fn fg(n: u8) -> String {
    format!("38;5;{n}")
}
const WS_COLORS: [u8; 12] = [39, 41, 208, 171, 220, 44, 204, 112, 141, 209, 80, 185];
/// Stable color per workspace name (same hash as the TS version, so colors don't change).
fn ws_color(name: &str) -> u8 {
    let mut h: u64 = 7;
    for ch in name.chars() {
        let mut buf = [0u16; 2];
        let unit = ch.encode_utf16(&mut buf)[0] as u64;
        h = (h * 31 + unit) & 0xffff_ffff;
    }
    WS_COLORS[(h % WS_COLORS.len() as u64) as usize]
}
fn len(s: &str) -> usize {
    s.chars().count()
}

struct Seg {
    t: String,
    c: Option<String>,
}
fn seg(t: impl Into<String>, c: impl Into<Option<String>>) -> Seg {
    Seg { t: t.into(), c: c.into() }
}
fn paint(segs: &[Seg]) -> String {
    segs.iter()
        .map(|g| match &g.c {
            Some(c) => format!("{E}{c}m{}{E}0m", g.t),
            None => g.t.clone(),
        })
        .collect()
}

fn wrap(text: &str, width: usize) -> Vec<String> {
    let width = width.max(1);
    let mut out = vec![];
    let mut ln = String::new();
    for w in text.split_whitespace() {
        if ln.is_empty() {
            ln = w.to_string();
        } else if len(&ln) + 1 + len(w) <= width {
            ln.push(' ');
            ln.push_str(w);
        } else {
            out.push(std::mem::take(&mut ln));
            ln = w.to_string();
        }
        while len(&ln) > width {
            let head: String = ln.chars().take(width).collect();
            out.push(head);
            ln = ln.chars().skip(width).collect();
        }
    }
    if !ln.is_empty() {
        out.push(ln);
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// Inline syntax when adding from the panel: leading "!" = urgent, "@fecha" = due date.
pub fn parse_inline(raw: &str) -> (String, bool, Option<String>) {
    let mut text = raw.trim().to_string();
    let mut urgent = false;
    if let Some(r) = text.strip_prefix('!') {
        urgent = true;
        text = r.trim().to_string();
    }
    let words: Vec<&str> = text.split(' ').collect();
    let mut due = None;
    // " @fecha" at the end, or "@fecha " at the start.
    if words.len() > 1 {
        let (idx, w) = if words.last().is_some_and(|w| w.starts_with('@') && w.len() > 1) {
            (words.len() - 1, *words.last().unwrap())
        } else if words[0].starts_with('@') && words[0].len() > 1 {
            (0, words[0])
        } else {
            (usize::MAX, "")
        };
        if idx != usize::MAX {
            if let Some(d) = dates::parse_due(&w[1..]) {
                due = Some(d);
                text = words
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| *i != idx)
                    .map(|(_, w)| *w)
                    .collect::<Vec<_>>()
                    .join(" ")
                    .trim()
                    .to_string();
            }
        }
    }
    (text, urgent, due)
}

#[derive(PartialEq, Clone, Copy)]
enum Mode {
    List,
    Add,
    Note,
    Reply,
}
#[derive(PartialEq, Clone, Copy)]
enum View {
    Open,
    History,
}
enum Undo {
    Done(u64),
    Removed(u64),
    Snooze(u64),
}

struct Panel {
    sel: usize,
    top: usize,
    mode: Mode,
    draft: String,
    note: String,
    show_done: bool,
    show_snoozed: bool,
    view: View,
    current: String, // workspace label being shown, "*" = all
    home: Option<String>,
    undo: Vec<Undo>,
}

fn group_name(it: &Item) -> String {
    let w = it.from.ws_name();
    if w == "tú" {
        "Míos".into()
    } else {
        w
    }
}

impl Panel {
    fn live(&self, i: &Item) -> bool {
        self.show_snoozed || !is_snoozed(i)
    }

    /// Tabs: [this workspace, others with items by importance, Todos]. 1-9 pick one, 0 = all.
    fn tabs(&self, st: &store::Store) -> Vec<(String, String, usize)> {
        let open: Vec<&Item> = st.items.iter().filter(|i| i.is_open() && !is_snoozed(i)).collect();
        let mut by: HashMap<String, Vec<&Item>> = HashMap::new();
        for i in &open {
            by.entry(group_name(i)).or_default().push(i);
        }
        let mut names: Vec<String> = by.keys().filter(|n| Some(*n) != self.home.as_ref()).cloned().collect();
        let best = |n: &String| by[n].iter().map(|i| tier(i)).min().unwrap_or(9);
        names.sort_by(|a, b| best(a).cmp(&best(b)).then_with(|| a.cmp(b)));
        let mut out: Vec<(String, String, usize)> = self
            .home
            .iter()
            .chain(names.iter())
            .map(|n| (n.clone(), n.clone(), by.get(n).map_or(0, Vec::len)))
            .collect();
        out.push(("*".into(), "Todos".into(), open.len()));
        out
    }
    fn visible(&self, st: &store::Store) -> Vec<Item> {
        if self.view == View::History {
            let mut a = st.archive.clone();
            a.sort_by(|x, y| y.archived_at.cmp(&x.archived_at));
            return a;
        }
        let mut v: Vec<Item> = st
            .items
            .iter()
            .filter(|i| {
                (self.show_done || i.is_open())
                    && self.live(i)
                    && (self.current == "*" || group_name(i) == self.current)
            })
            .cloned()
            .collect();
        v.sort_by(cmp);
        v
    }
    fn pick(&mut self, key: String) {
        self.current = key;
        self.sel = 0;
        self.top = 0;
    }
    fn move_tab(&mut self, d: i64) {
        let t = self.tabs(&store::load());
        let i = t.iter().position(|x| x.0 == self.current).unwrap_or(0) as i64;
        let n = t.len() as i64;
        self.pick(t[((i + d) % n + n) as usize % n as usize].0.clone());
    }

    fn draw(&mut self) {
        let (cols, rows_n) = terminal::size().unwrap_or((40, 24));
        let w = (cols as usize).max(20);
        let h = rows_n as usize;
        let all = store::load();
        let list = self.visible(&all);
        self.sel = self.sel.min(list.len().saturating_sub(1));
        let hist = self.view == View::History;
        let show_ws = self.current == "*";
        let open: Vec<&Item> = all.items.iter().filter(|i| i.is_open() && !is_snoozed(i)).collect();
        let urgent_n = open.iter().filter(|i| i.is_urgent()).count();
        let snoozed_n = all.items.iter().filter(|i| i.is_open() && is_snoozed(i)).count();

        // Tab strip, wrapped by segments.
        let mut strip: Vec<Vec<Seg>> = vec![vec![]];
        let mut used = 0;
        for (i, (key, label, n)) in self.tabs(&all).iter().enumerate() {
            let num = if key == "*" {
                "0".to_string()
            } else if i < 9 {
                (i + 1).to_string()
            } else {
                " ".into()
            };
            let on = *key == self.current;
            let col = if key == "*" { 250 } else { ws_color(label) };
            let text = format!(" {num} {label}{} ", if *n > 0 { format!(" {n}") } else { String::new() });
            let l = len(&text);
            if used + l > w && !strip.last().unwrap().is_empty() {
                strip.push(vec![]);
                used = 0;
            }
            strip.last_mut().unwrap().push(seg(text, Some(if on { format!("1;4;{}", fg(col)) } else { fg(244) })));
            used += l;
        }

        let mut rows: Vec<(Vec<Seg>, usize)> = vec![];
        for (idx, it) in list.iter().enumerate() {
            let group = group_name(it);
            let color = ws_color(&group);
            let done = it.status == "done" || hist;
            let urgent = it.is_urgent() && !done;
            let picked = idx == self.sel;
            let zz = is_snoozed(it);
            let ptr = || seg(if picked { "›" } else { " " }, Some(format!("1;{}", fg(81))));
            let mark = if hist {
                if it.closed_as.as_deref() == Some("done") {
                    "✓ "
                } else {
                    "– "
                }
            } else if done {
                "✓ "
            } else if zz {
                "⏾ "
            } else if urgent {
                "▲ "
            } else {
                "● "
            };
            let mark_c = if hist {
                fg(if it.closed_as.as_deref() == Some("done") { 108 } else { 244 })
            } else if done {
                fg(108)
            } else if zz {
                fg(244)
            } else if urgent {
                format!("1;{}", fg(196))
            } else {
                fg(color)
            };
            let text_c = if done || zz {
                format!("2;{}", fg(250))
            } else if urgent {
                format!("1;{}", fg(210))
            } else if picked {
                format!("1;{}", fg(231))
            } else {
                fg(253)
            };
            for (k, l) in wrap(&it.text, w.saturating_sub(4)).into_iter().enumerate() {
                rows.push((
                    vec![
                        ptr(),
                        if k == 0 { seg(mark, Some(mark_c.clone())) } else { seg("  ", None) },
                        seg(l, Some(text_c.clone())),
                    ],
                    idx,
                ));
            }
            // Meta: [workspace when showing all] · agent · age · due · blocking · expiry.
            let (age, stale) = dates::age(&it.created_at);
            let mut meta = vec![seg("   ", None)];
            if show_ws || hist {
                meta.push(seg(format!("{group} · "), Some(fg(color))));
            }
            if let Some(a) = it.from.agent() {
                meta.push(seg(format!("{a} · "), Some(fg(244))));
            }
            meta.push(seg(age, Some(if stale && !done { format!("1;{}", fg(208)) } else { fg(244) })));
            if let (Some(due), false) = (&it.due, done) {
                let (t, overdue) = dates::due_label(due);
                let col = if overdue {
                    format!("1;{}", fg(196))
                } else if t == "vence hoy" {
                    format!("1;{}", fg(220))
                } else if t == "vence mañana" {
                    fg(214)
                } else {
                    fg(109)
                };
                meta.push(seg(format!(" · {t}"), Some(col)));
            }
            if it.blocking && !done {
                meta.push(seg(" · ⏸ bloquea", Some(format!("1;{}", fg(213)))));
            }
            if zz {
                meta.push(seg(
                    format!(" · pospuesto hasta {}", short_local(it.snooze_until.as_deref().unwrap_or(""))),
                    Some(fg(244)),
                ));
            }
            if is_expired(it) {
                meta.push(seg(" · ¿obsoleto?", Some(fg(180))));
            }
            let mut cur: Vec<Seg> = vec![];
            let mut u = 0;
            for g in meta {
                let l = len(&g.t);
                if u + l > w && cur.len() > 1 {
                    rows.push((std::mem::take(&mut cur), idx));
                    let t = g.t.strip_prefix(" · ").unwrap_or(&g.t).to_string();
                    u = 3 + len(&t);
                    cur = vec![seg("   ", None), seg(t, g.c)];
                } else {
                    cur.push(g);
                    u += l;
                }
            }
            rows.push((cur, idx));
            if let Some(n) = &it.note {
                for l in wrap(&format!("↳ {n}"), w.saturating_sub(4)) {
                    rows.push((vec![seg(format!("   {l}"), Some(fg(117)))], idx));
                }
            }
            // Conversation: only the last exchange. The agent answers with `pending reply`, never in the session.
            let th = it.thread.as_deref().unwrap_or(&[]);
            let last_user = th.iter().rev().find(|t| t.by == "user");
            let last_agent = th.iter().rev().find(|t| t.by == "agent");
            if let Some(lu) = last_user {
                for l in wrap(&format!("tú: {}", lu.text), w.saturating_sub(5)) {
                    rows.push((vec![seg(format!("   ↳ {l}"), Some(fg(244)))], idx));
                }
            }
            match last_agent {
                Some(la) if last_user.is_none_or(|lu| la.at >= lu.at) => {
                    let who = it.from.agent().unwrap_or("agente");
                    for l in wrap(&format!("{who}: {}", la.text), w.saturating_sub(5)) {
                        rows.push((vec![seg(format!("   ↳ {l}"), Some(fg(114)))], idx));
                    }
                }
                _ => {
                    if last_user.is_some() && !done {
                        rows.push((vec![seg("   ⋯ esperando respuesta", Some(fg(221)))], idx));
                    }
                }
            }
        }

        let strip_rows = if hist { 0 } else { strip.len() };
        let avail = h.saturating_sub(4 + strip_rows).max(3);
        if let Some(first) = rows.iter().position(|r| r.1 == self.sel) {
            let last = rows.iter().rposition(|r| r.1 == self.sel).unwrap();
            if first < self.top {
                self.top = first;
            }
            if last >= self.top + avail {
                self.top = last + 1 - avail;
            }
        }
        self.top = self.top.min(rows.len().saturating_sub(avail));

        let title = if hist { format!("Historial ({})", list.len()) } else { format!("Pendientes ({})", open.len()) };
        let dim = |s: &str| c("2", s);
        let mut out = format!("{E}H{E}2J{}", c(&format!("1;{}", fg(81)), &format!(" {title}")));
        if urgent_n > 0 && !hist {
            out +=
                &c(&format!("1;{}", fg(196)), &format!(" · {urgent_n} urgente{}", if urgent_n > 1 { "s" } else { "" }));
        }
        if !hist && snoozed_n > 0 {
            out += &dim(&format!(
                " · {snoozed_n} pospuesto{}{}",
                if snoozed_n > 1 { "s" } else { "" },
                if self.show_snoozed { " (visibles)" } else { "" }
            ));
        }
        if !hist && !self.show_done {
            out += &dim(" · sin hechos");
        }
        out += "\r\n";
        if !hist {
            for r in &strip {
                out += &paint(r);
                out += "\r\n";
            }
        }
        out += &c(&fg(238), &"─".repeat(w));
        out += "\r\n";
        if list.is_empty() {
            out += &dim(&if hist {
                " Historial vacío.".to_string()
            } else if self.current == "*" {
                " Sin pendientes.".into()
            } else {
                format!(" Nada pendiente en {}. Tab o 0 para ver otros.", self.current)
            });
            out += "\r\n";
        }
        for r in rows.iter().skip(self.top).take(avail) {
            out += &paint(&r.0);
            out += "\r\n";
        }
        out += &format!("{E}{};1H{}", h.saturating_sub(1), c(&fg(238), &"─".repeat(w)));
        let help = if hist {
            if w >= 50 {
                "j/k mover · u recuperar · v volver · q salir"
            } else {
                "j/k u v q"
            }
        } else if w >= 78 {
            "Tab/1-9/0 ver · ⏎ ir · r responder · d hecho · z posponer · u deshacer · x quitar · a nuevo · q"
        } else if w >= 46 {
            "Tab 1-9 ⏎ ir · r resp · d hecho · z pospon · u deshacer · a q"
        } else {
            "Tab ⏎ r d z u a q"
        };
        let prompt = match self.mode {
            Mode::Add => " + ",
            Mode::Note => " nota: ",
            _ => " responder: ",
        };
        let take = |s: &str| -> String { format!(" {s}").chars().take(w).collect() };
        out += &format!("{E}{h};1H");
        out += &if self.mode == Mode::List {
            if !self.note.is_empty() {
                c(&fg(222), &take(&self.note))
            } else {
                c(&fg(245), &take(help))
            }
        } else {
            format!("{}{}█", c(&fg(81), prompt), self.draft)
        };
        let mut so = std::io::stdout().lock();
        let _ = so.write_all(out.as_bytes());
        let _ = so.flush();
    }

    /// Returns false to quit.
    fn handle_key(&mut self, k: &str) -> bool {
        self.note.clear();
        let st = store::load();
        let list = self.visible(&st);
        let cur = list.get(self.sel).cloned();
        if self.mode != Mode::List {
            match k {
                "\r" => {
                    let t = self.draft.trim().to_string();
                    self.draft.clear();
                    match (self.mode, &cur) {
                        (Mode::Add, _) if !t.is_empty() => {
                            let (text, urgent, due) = parse_inline(&t);
                            if !text.is_empty() {
                                ops::add_item(text, From::User, urgent, false, due);
                            }
                        }
                        (Mode::Note, Some(cur)) => {
                            let n = (!t.is_empty()).then_some(t.as_str());
                            let hit = ops::close_items(&[cur.id], false, n);
                            self.note = join_msgs(hit.iter().map(|i| herdr::wake_agent(i, "resuelto", n)));
                        }
                        (Mode::Reply, Some(cur)) if !t.is_empty() => {
                            ops::add_thread(cur.id, "user", &t);
                            self.note = herdr::ask_agent(cur, &t);
                        }
                        _ => {}
                    }
                    self.mode = Mode::List;
                }
                "\x1b" => {
                    self.draft.clear();
                    self.mode = Mode::List;
                }
                "\x7f" => {
                    self.draft.pop();
                }
                "\x03" => return false,
                k if !k.starts_with('\x1b') && k.chars().all(|ch| ch >= ' ') => self.draft.push_str(k),
                _ => {}
            }
            self.draw();
            return true;
        }
        let cur_open = cur.as_ref().is_some_and(|c| c.is_open());
        match k {
            "q" | "\x03" => return false,
            "j" | "\x1b[B" => self.sel = (self.sel + 1).min(list.len().saturating_sub(1)),
            "k" | "\x1b[A" => self.sel = self.sel.saturating_sub(1),
            "v" => {
                self.view = if self.view == View::Open { View::History } else { View::Open };
                self.sel = 0;
                self.top = 0;
            }
            _ if self.view == View::History => {
                if let ("u", Some(cur)) = (k, &cur) {
                    ops::restore(&[cur.id]);
                    self.note = "recuperado".into();
                }
            }
            "\t" | "\x1b[C" | "l" => self.move_tab(1),
            "\x1b[Z" | "\x1b[D" | "h" => self.move_tab(-1),
            "0" => self.pick("*".into()),
            "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" => {
                let n: usize = k.parse().unwrap();
                if let Some(t) = self.tabs(&st).get(n - 1) {
                    if t.0 != "*" {
                        self.pick(t.0.clone());
                    }
                }
            }
            "a" => self.mode = Mode::Add,
            "t" => self.show_done = !self.show_done,
            "Z" => self.show_snoozed = !self.show_snoozed,
            "r" if cur_open => self.mode = Mode::Reply,
            "\r" => {
                if let Some(cur) = &cur {
                    self.note = herdr::focus_item(cur);
                }
            }
            "d" => {
                if let Some(cur) = &cur {
                    if cur.status == "done" {
                        ops::reopen(&[cur.id]);
                    } else {
                        self.undo.push(Undo::Done(cur.id));
                        let hit = ops::close_items(&[cur.id], false, None);
                        self.note = join_msgs(hit.iter().map(|i| herdr::wake_agent(i, "resuelto", None)));
                    }
                }
            }
            "n" if cur_open => self.mode = Mode::Note,
            "z" => {
                if let Some(cur) = &cur {
                    if is_snoozed(cur) {
                        ops::snooze(&[cur.id], None);
                        self.note = "ya no está pospuesto".into();
                    } else {
                        self.undo.push(Undo::Snooze(cur.id));
                        ops::snooze(&[cur.id], Some(dates::tomorrow_morning()));
                        self.note = "pospuesto hasta mañana 08:00".into();
                    }
                }
            }
            "!" => {
                if let Some(cur) = &cur {
                    let id = cur.id;
                    store::mutate(|s| {
                        if let Some(i) = s.items.iter_mut().find(|x| x.id == id) {
                            i.priority = Some(if i.is_urgent() { "normal" } else { "urgent" }.into());
                        }
                    });
                }
            }
            "x" => {
                if let Some(cur) = &cur {
                    self.undo.push(Undo::Removed(cur.id));
                    let hit = ops::close_items(&[cur.id], true, None);
                    let m = join_msgs(hit.iter().map(|i| herdr::wake_agent(i, "descartado", None)));
                    self.note = if m.is_empty() { "quitado (u deshace)".into() } else { m };
                }
            }
            "u" => match self.undo.pop() {
                None => self.note = "nada que deshacer".into(),
                Some(u) => {
                    match u {
                        Undo::Removed(id) => {
                            ops::restore(&[id]);
                        }
                        Undo::Done(id) => {
                            ops::reopen(&[id]);
                        }
                        Undo::Snooze(id) => {
                            ops::snooze(&[id], None);
                        }
                    }
                    self.note = "deshecho".into();
                }
            },
            "c" => self.note = format!("{} hecho(s) archivado(s)", ops::archive_done()),
            _ => {}
        }
        self.draw();
        true
    }
}

fn join_msgs(it: impl Iterator<Item = String>) -> String {
    it.filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ")
}

fn key_str(k: KeyEvent) -> Option<String> {
    if k.kind == KeyEventKind::Release {
        return None;
    }
    let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
    Some(match k.code {
        KeyCode::Char('c') if ctrl => "\x03".into(),
        KeyCode::Char(_) if ctrl => return None,
        KeyCode::Char(ch) => ch.to_string(),
        KeyCode::Enter => "\r".into(),
        KeyCode::Esc => "\x1b".into(),
        KeyCode::Backspace => "\x7f".into(),
        KeyCode::Tab => "\t".into(),
        KeyCode::BackTab => "\x1b[Z".into(),
        KeyCode::Up => "\x1b[A".into(),
        KeyCode::Down => "\x1b[B".into(),
        KeyCode::Right => "\x1b[C".into(),
        KeyCode::Left => "\x1b[D".into(),
        _ => return None,
    })
}

fn mtime() -> Option<SystemTime> {
    std::fs::metadata(data_path()).and_then(|m| m.modified()).ok()
}

pub fn run() {
    if !std::io::stdin().is_terminal() {
        eprintln!("El panel necesita una terminal interactiva");
        std::process::exit(1);
    }
    // Workspace this panel lives in (the panel pane's own env); falls back to the focused one (popup).
    let home = {
        let id = std::env::var("HERDR_WORKSPACE_ID").ok();
        let l = herdr::workspaces();
        l.iter().find(|w| Some(&w.id) == id.as_ref()).or_else(|| l.iter().find(|w| w.focused)).map(|w| w.label.clone())
    };
    let mut p = Panel {
        sel: 0,
        top: 0,
        mode: Mode::List,
        draft: String::new(),
        note: String::new(),
        show_done: true,
        show_snoozed: false,
        view: View::Open,
        current: home.clone().unwrap_or_else(|| "*".into()),
        home,
        undo: vec![],
    };

    let _ = terminal::enable_raw_mode();
    print!("{E}?1049h{E}?25l");
    let restore = || {
        print!("{E}?1049l{E}?25h");
        let _ = std::io::stdout().flush();
        let _ = terminal::disable_raw_mode();
    };
    let mut last = mtime();
    let mut last_tick = Instant::now();
    p.draw();
    loop {
        match event::poll(Duration::from_millis(500)) {
            Ok(true) => match event::read() {
                Ok(Event::Key(k)) => {
                    if let Some(s) = key_str(k) {
                        if !p.handle_key(&s) {
                            break;
                        }
                    }
                }
                Ok(Event::Resize(..)) => p.draw(),
                Ok(_) => {}
                Err(_) => break,
            },
            Ok(false) => {}
            Err(_) => break,
        }
        // Redraw when another process changes the file, and every minute to keep "hace Xm" fresh.
        let m = mtime();
        if m != last {
            last = m;
            p.draw();
        } else if last_tick.elapsed() >= Duration::from_secs(60) && p.mode == Mode::List {
            p.draw();
        }
        if last_tick.elapsed() >= Duration::from_secs(60) {
            last_tick = Instant::now();
        }
    }
    restore();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inline_syntax() {
        let (t, urgent, due) = parse_inline("!Revisar el PR @mañana");
        assert_eq!(t, "Revisar el PR");
        assert!(urgent);
        assert_eq!(due, Some(dates::add_days(&dates::today(), 1)));
        let (t, urgent, due) = parse_inline("escribir a ana@correo.com");
        assert_eq!((t.as_str(), urgent, due), ("escribir a ana@correo.com", false, None));
    }

    #[test]
    fn wraps_words_and_long_tokens() {
        assert_eq!(wrap("uno dos tres", 7), ["uno dos", "tres"]);
        assert_eq!(wrap("abcdefghij", 4), ["abcd", "efgh", "ij"]);
        assert_eq!(wrap("", 4), [""]);
    }

    #[test]
    fn workspace_colors_are_stable() {
        assert_eq!(ws_color("api"), ws_color("api"));
        assert!(WS_COLORS.contains(&ws_color("Personal")));
    }
}
