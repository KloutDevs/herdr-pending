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

const USAGE: &str = "Uso: pending <comando>
  add [--urgent] [--blocking] [--until FECHA] [--force] \"texto\"
        Anota un pendiente para el usuario (imprime su id).
        Si ya hay uno abierto casi igual (mismo workspace) no crea otro; --force lo crea igual.
        --blocking: quedas esperando; cuando el usuario lo resuelva, herdr te avisa.
        FECHA: hoy, mañana, +3d, lunes..domingo, 2026-12-31 o 31/12
  list [--all|--done|--json] [--ws NOMBRE] [--agent NOMBRE]
  done <id...> [--note \"texto\"]   Marca como hecho (la nota la leen los agentes con list --done)
  reopen <id...>                  Vuelve a abrir
  rm <id...>                      Quita (queda en el historial)
  clear --done                    Archiva todos los hechos
  history [--limit N]             Historial de archivados
  restore <id...>                 Recupera del historial
  reply <id> \"texto\"              (agentes) Respuesta breve a lo que el usuario preguntó en ese pendiente
  snooze <id> [FECHA]             Oculta hasta FECHA (por defecto mañana 08:00)
  clear --stale                   Archiva abiertos sin fecha de más de 7 días
  status [--all]                  Una línea para la barra de herdr (pendientes de este workspace)
  jump                            Va al pendiente más importante (cambia de workspace)
  init                            Revisa que todo esté instalado y configurado
  panel                           Panel interactivo en esta terminal
  toggle                          Apaga/enciende el panel lateral (encendido, aparece solo cuando hay pendientes)
  ensure                          Muestra u oculta los paneles según haya pendientes
  follow                          Lleva el panel de cada workspace a su pestaña activa (lo usa herdr al cambiar de pestaña)
  popup                           Abre los pendientes en una ventana flotante (sirve en cualquier workspace)";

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
                        "Ya existe el pendiente #{} casi igual; no se creó otro (usa --force si es distinto).",
                        dup.id
                    );
                    return;
                }
            }
            let due = until.map(|u| {
                dates::parse_due(&u).unwrap_or_else(|| {
                    eprintln!("Fecha no válida: {u}");
                    exit(2)
                })
            });
            let it = ops::add_item(text.clone(), org, urgent, blocking, due);
            herdr::notify(
                if urgent || blocking { "Pendiente urgente" } else { "Pendiente nuevo" },
                &format!("{text} ({})", it.from.label()),
                urgent || blocking,
            );
            println!("{}", it.id);
            panels::follow_detached();
            if blocking {
                eprintln!("Pendiente bloqueante: espera la respuesta; herdr te avisará cuando el usuario lo resuelva.");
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
                println!("Sin pendientes.");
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
            println!("{} actualizado(s){}", hit.len(), joined(msgs));
            panels::follow_detached();
        }
        "reopen" => {
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            println!("{} actualizado(s)", ops::reopen(&want));
        }
        "rm" => {
            let want = ids(&rest);
            if want.is_empty() {
                usage();
            }
            let hit = ops::close_items(&want, true, None);
            let msgs = hit.iter().map(|i| herdr::wake_agent(i, "descartado", None)).collect();
            println!("{} quitado(s) (en el historial){}", hit.len(), joined(msgs));
            panels::follow_detached();
        }
        "reply" => {
            if rest.is_empty() {
                usage();
            }
            let id: u64 = rest.remove(0).parse().unwrap_or_else(|_| usage());
            let text = rest.join(" ").trim().to_string();
            if text.is_empty() {
                usage();
            }
            let short: String = text.chars().take(400).collect();
            match ops::add_thread(id, "agent", &short) {
                Some(_) => println!("respuesta guardada"),
                None => println!("No existe el pendiente #{id}"),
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
                    eprintln!("Fecha no válida");
                    exit(2)
                });
                dates::morning_of(&d)
            };
            println!(
                "{} pospuesto(s) hasta {} UTC",
                ops::snooze(&[id], Some(until.clone())),
                until.get(..16).unwrap_or(&until).replace('T', " ")
            );
        }
        "status" => status(take_flag(&mut rest, "--all")),
        "jump" => jump(),
        "init" => init(),
        "clear" => {
            if take_flag(&mut rest, "--stale") {
                println!("{} archivado(s) por viejos (> {} días, sin fecha)", ops::archive_stale(), dates::EXPIRE_DAYS);
                return;
            }
            if !take_flag(&mut rest, "--done") {
                usage();
            }
            println!("{} archivado(s)", ops::archive_done());
        }
        "history" => {
            let limit: usize = take_opt(&mut rest, "--limit").and_then(|x| x.parse().ok()).unwrap_or(30);
            let mut arch = store::load().archive;
            arch.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
            arch.truncate(limit);
            if arch.is_empty() {
                println!("Historial vacío.");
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
            println!("{} recuperado(s)", ops::restore(&want));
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
        println!("Sin pendientes con sesión de origen.");
        return;
    };
    let err = herdr::focus_item(it);
    if err.is_empty() {
        println!("Fui al pendiente #{} ({})", it.id, it.from.ws_name());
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
    ok(has(&herdr::bin()), "herdr disponible", "");
    ok(has("pending"), "comando `pending` en el PATH", "ln -s <repo>/pending ~/.local/bin/pending");
    ok(
        herdr::run(&["plugin", "list"]).stdout.contains(herdr::PLUGIN_ID),
        "plugin klout.pending instalado en herdr",
        "herdr plugin link <repo>",
    );
    ok(
        read(home.join(".claude/CLAUDE.md")).to_lowercase().contains("pending"),
        "instrucción para agentes en ~/.claude/CLAUDE.md",
        "ver README: «Texto sugerido para los agentes»",
    );
    ok(cfg.contains(herdr::PLUGIN_ID), "atajos de teclado en config.toml", "ver README: «Atajos»");
    ok(cfg.contains("pending status"), "aviso en la barra de herdr (opcional)", "ver README: «Barra de herdr»");
    ok(store::data_path().exists(), "ya hay datos de pendientes (se crean al primer add)", "");
}
