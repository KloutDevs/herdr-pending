// Store operations shared by the CLI and the panel.
use crate::dates::now_iso;
use crate::logic::is_expired;
use crate::store::{mutate, From, Item, ThreadMsg};

/// done=false -> mark done (with optional note); removed=true -> move to the archive.
pub fn close_items(want: &[u64], removed: bool, note: Option<&str>) -> Vec<Item> {
    mutate(|s| {
        let at = now_iso();
        let hit: Vec<Item> = s.items.iter().filter(|i| want.contains(&i.id)).cloned().collect();
        if removed {
            s.items.retain(|i| !want.contains(&i.id));
            for i in &hit {
                let mut a = i.clone();
                a.closed_as = Some("removed".into());
                a.archived_at = Some(at.clone());
                s.archive.push(a);
            }
        } else {
            for i in s.items.iter_mut().filter(|i| want.contains(&i.id)) {
                i.status = "done".into();
                i.done_at = Some(at.clone());
                if let Some(n) = note {
                    i.note = Some(n.to_string());
                }
            }
        }
        hit
    })
}

fn archive_where(pred: impl Fn(&Item) -> bool, as_: &str) -> usize {
    mutate(|s| {
        let at = now_iso();
        let (gone, keep): (Vec<Item>, Vec<Item>) = std::mem::take(&mut s.items).into_iter().partition(|i| pred(i));
        s.items = keep;
        let n = gone.len();
        s.archive.extend(gone.into_iter().map(|mut i| {
            i.closed_as = Some(as_.into());
            i.archived_at = Some(at.clone());
            i
        }));
        n
    })
}
pub fn archive_done() -> usize {
    archive_where(|i| i.status == "done", "done")
}
pub fn archive_stale() -> usize {
    archive_where(is_expired, "stale")
}

pub fn restore(want: &[u64]) -> usize {
    mutate(|s| {
        let (back, keep): (Vec<Item>, Vec<Item>) =
            std::mem::take(&mut s.archive).into_iter().partition(|i| want.contains(&i.id));
        s.archive = keep;
        let n = back.len();
        for mut i in back {
            i.status = "open".into();
            i.done_at = None;
            i.closed_as = None;
            i.archived_at = None;
            s.items.push(i);
        }
        n
    })
}
pub fn reopen(want: &[u64]) -> usize {
    mutate(|s| {
        s.items
            .iter_mut()
            .filter(|i| want.contains(&i.id))
            .map(|i| {
                i.status = "open".into();
                i.done_at = None;
            })
            .count()
    })
}
pub fn snooze(want: &[u64], until: Option<String>) -> usize {
    mutate(|s| {
        s.items
            .iter_mut()
            .filter(|i| want.contains(&i.id))
            .map(|i| {
                i.snooze_until = until.clone();
            })
            .count()
    })
}
pub fn add_thread(id: u64, by: &str, text: &str) -> Option<Item> {
    mutate(|s| {
        s.items.iter_mut().find(|x| x.id == id).map(|i| {
            i.thread.get_or_insert_with(Vec::new).push(ThreadMsg { by: by.into(), text: text.into(), at: now_iso() });
            i.clone()
        })
    })
}
pub fn add_item(text: String, from: From, urgent: bool, blocking: bool, review: bool, due: Option<String>) -> Item {
    mutate(|s| {
        let mut it = Item::new(s.next_id, text, from);
        s.next_id += 1;
        if urgent {
            it.priority = Some("urgent".into());
        }
        it.blocking = blocking;
        if review {
            it.kind = Some("review".into());
        }
        it.due = due;
        s.items.push(it.clone());
        it
    })
}
