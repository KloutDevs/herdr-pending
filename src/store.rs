// Shared JSON store (same format as the original TypeScript version) and its cross-process lock.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime};

pub fn state_dir() -> &'static PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = std::env::var_os("HERDR_PENDING_DIR").map(PathBuf::from).unwrap_or_else(|| {
            let base = std::env::var_os("XDG_STATE_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".local/state"));
            base.join("herdr-pending")
        });
        let _ = fs::create_dir_all(&dir);
        dir
    })
}
pub fn data_path() -> PathBuf {
    state_dir().join("pending.json")
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

/// `"user"` or an origin object.
#[derive(Clone, Debug)]
pub enum From {
    User,
    Agent(Origin),
}

impl Serialize for From {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            From::User => s.serialize_str("user"),
            From::Agent(o) => o.serialize(s),
        }
    }
}
impl<'de> Deserialize<'de> for From {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = Value::deserialize(d)?;
        if v.is_string() {
            return Ok(From::User);
        }
        Ok(From::Agent(serde_json::from_value(v).unwrap_or_default()))
    }
}
impl From {
    pub fn origin(&self) -> Option<&Origin> {
        match self {
            From::User => None,
            From::Agent(o) => Some(o),
        }
    }
    pub fn pane(&self) -> Option<&str> {
        self.origin().and_then(|o| o.pane.as_deref())
    }
    pub fn agent(&self) -> Option<&str> {
        self.origin().and_then(|o| o.agent.as_deref())
    }
    /// Workspace name shown in lists ("you" for items the user wrote).
    pub fn ws_name(&self) -> String {
        match self {
            From::User => "you".into(),
            From::Agent(o) => {
                o.workspace_label.clone().or_else(|| o.workspace.clone()).unwrap_or_else(|| "session".into())
            }
        }
    }
    pub fn label(&self) -> String {
        match self {
            From::User => "you".into(),
            From::Agent(o) => {
                let parts: Vec<String> = [o.workspace_label.clone().or_else(|| o.workspace.clone()), o.agent.clone()]
                    .into_iter()
                    .flatten()
                    .filter(|s| !s.is_empty())
                    .collect();
                if parts.is_empty() {
                    "session".into()
                } else {
                    parts.join(" · ")
                }
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ThreadMsg {
    pub by: String,
    pub text: String,
    pub at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: u64,
    pub text: String,
    pub status: String, // "open" | "done"
    pub from: From,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blocking: bool,
    /// "review": something the agent wants the user to look at (not a decision). Absent = decision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub closed_as: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snooze_until: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<Vec<ThreadMsg>>,
    /// Unknown fields are kept so older/newer versions can share the file.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Item {
    pub fn new(id: u64, text: String, from: From) -> Self {
        Item {
            id,
            text,
            status: "open".into(),
            from,
            created_at: crate::dates::now_iso(),
            priority: None,
            due: None,
            blocking: false,
            kind: None,
            note: None,
            done_at: None,
            closed_as: None,
            archived_at: None,
            snooze_until: None,
            thread: None,
            extra: Map::new(),
        }
    }
    pub fn is_open(&self) -> bool {
        self.status == "open"
    }
    pub fn is_review(&self) -> bool {
        self.kind.as_deref() == Some("review")
    }
    pub fn is_urgent(&self) -> bool {
        self.priority.as_deref() == Some("urgent")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Store {
    #[serde(default = "two")]
    pub version: u32,
    #[serde(default = "one")]
    pub next_id: u64,
    #[serde(default)]
    pub items: Vec<Item>,
    #[serde(default)]
    pub archive: Vec<Item>,
}
fn two() -> u32 {
    2
}
fn one() -> u64 {
    1
}

pub fn load() -> Store {
    let empty = Store { version: 2, next_id: 1, items: vec![], archive: vec![] };
    match fs::read_to_string(data_path()) {
        Ok(s) => match serde_json::from_str::<Store>(&s) {
            Ok(mut st) => {
                st.version = 2;
                st
            }
            Err(e) => {
                eprintln!("Could not read pending.json: {e}");
                std::process::exit(1)
            }
        },
        Err(_) => empty,
    }
}

/// mkdir-based lock shared with the TS version: atomic across processes; stale after `stale`.
pub struct DirLock(PathBuf);
impl DirLock {
    pub fn acquire(path: PathBuf, stale: Duration, give_up: Duration, step: Duration, what: &str) -> DirLock {
        Self::try_acquire(path, stale, give_up, step).unwrap_or_else(|| {
            eprintln!("Could not take the {what} lock");
            std::process::exit(1)
        })
    }
    pub fn try_acquire(path: PathBuf, stale: Duration, give_up: Duration, step: Duration) -> Option<DirLock> {
        let start = Instant::now();
        loop {
            if fs::create_dir(&path).is_ok() {
                return Some(DirLock(path));
            }
            if let Ok(m) = fs::metadata(&path).and_then(|m| m.modified()) {
                if SystemTime::now().duration_since(m).unwrap_or_default() > stale {
                    let _ = fs::remove_dir(&path);
                }
            }
            if start.elapsed() > give_up {
                return None;
            }
            sleep(step);
        }
    }
}
impl Drop for DirLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

/// Load, change and save the store under the lock (several agents can write at once).
pub fn mutate<T>(f: impl FnOnce(&mut Store) -> T) -> T {
    let _lock = DirLock::acquire(
        state_dir().join("lock"),
        Duration::from_secs(10),
        Duration::from_secs(5),
        Duration::from_millis(25),
        "pendientes",
    );
    let mut store = load();
    let out = f(&mut store);
    let tmp = state_dir().join(format!("pending.json.{}.tmp", std::process::id()));
    let json = serde_json::to_string_pretty(&store).expect("serialize");
    if fs::write(&tmp, json).and_then(|_| fs::rename(&tmp, data_path())).is_err() {
        eprintln!("Could not save pending.json");
        std::process::exit(1);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_file_format_and_unknown_fields() {
        let raw = r#"{"version":2,"nextId":3,"items":[
            {"id":1,"text":"a","status":"open","from":"user","createdAt":"2026-01-01T00:00:00.000Z","futureField":42},
            {"id":2,"text":"b","status":"done","from":{"pane":"w1:p1","workspaceLabel":"api","agent":"claude"},
             "createdAt":"2026-01-01T00:00:00.000Z","blocking":true,"thread":[{"by":"user","text":"hi","at":"x"}]}
        ],"archive":[]}"#;
        let st: Store = serde_json::from_str(raw).unwrap();
        assert!(matches!(st.items[0].from, From::User));
        assert_eq!(st.items[1].from.label(), "api · claude");
        let back = serde_json::to_value(&st).unwrap();
        assert_eq!(back["items"][0]["from"], "user");
        assert_eq!(back["items"][0]["futureField"], 42);
        assert_eq!(back["items"][1]["blocking"], true);
        assert!(back["items"][0].get("blocking").is_none());
    }
}
