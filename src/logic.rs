// Ordering, filters and the plain-text line used by `pending list`.
use crate::dates::{self, diff_days, parse_iso, today, EXPIRE_DAYS};
use crate::store::Item;
use chrono::Utc;
use std::cmp::Ordering;
use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

/// What matters first: urgent > overdue/due today > blocking an agent > due soon > the rest.
pub fn tier(i: &Item) -> u8 {
    if i.is_urgent() {
        return 0;
    }
    let d = i.due.as_deref().map(|d| diff_days(d, &today()));
    if matches!(d, Some(d) if d <= 0) {
        return 1;
    }
    if i.blocking {
        return 2;
    }
    if matches!(d, Some(d) if d <= 2) {
        return 3;
    }
    4
}
/// Ties: earliest due date, then oldest.
pub fn cmp(a: &Item, b: &Item) -> Ordering {
    if a.status != b.status {
        return if a.is_open() { Ordering::Less } else { Ordering::Greater };
    }
    let (ta, tb) = (tier(a), tier(b));
    if ta != tb {
        return ta.cmp(&tb);
    }
    if a.due != b.due {
        return a.due.as_deref().unwrap_or("9999").cmp(b.due.as_deref().unwrap_or("9999"));
    }
    a.id.cmp(&b.id)
}
pub fn is_snoozed(i: &Item) -> bool {
    i.snooze_until.as_deref().and_then(parse_iso).is_some_and(|d| d > Utc::now())
}
pub fn is_expired(i: &Item) -> bool {
    i.is_open()
        && i.due.is_none()
        && !i.blocking
        && !i.is_urgent()
        && parse_iso(&i.created_at).is_some_and(|d| (Utc::now() - d).num_milliseconds() > EXPIRE_DAYS * 86_400_000)
}

fn norm(t: &str) -> HashSet<String> {
    let plain: String = t.to_lowercase().nfd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).collect();
    plain
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .filter(|w| w.len() > 2)
        .map(String::from)
        .collect()
}
/// Near-duplicate check used by `add` (same words, mostly).
pub fn similar(a: &str, b: &str) -> bool {
    let (x, y) = (norm(a), norm(b));
    if x.is_empty() || y.is_empty() {
        return a.trim().to_lowercase() == b.trim().to_lowercase();
    }
    let inter = x.intersection(&y).count() as f64;
    inter / x.len().min(y.len()) as f64 >= 0.8 && inter / x.len().max(y.len()) as f64 >= 0.6
}

pub fn line(i: &Item) -> String {
    let mut bits = vec![i.from.label(), dates::age(&i.created_at).0];
    if let Some(d) = &i.due {
        bits.push(dates::due_label(d).0);
    }
    if i.is_review() {
        bits.push("review".into());
    }
    if i.blocking {
        bits.push("blocking".into());
    }
    let mark = if i.status == "done" {
        'x'
    } else if i.is_urgent() {
        '!'
    } else {
        ' '
    };
    let mut s = format!("{:>3} [{}] {}  ({})", i.id, mark, i.text, bits.join(" · "));
    if let Some(n) = &i.note {
        s += &format!("\n      note: {n}");
    }
    for t in i.thread.iter().flatten() {
        s += &format!("\n      {}: {}", if t.by == "user" { "user" } else { "agent" }, t.text);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{From, Item};

    fn item(id: u64) -> Item {
        Item::new(id, format!("item {id}"), From::User)
    }

    #[test]
    fn near_duplicates() {
        assert!(similar("Review the PR for the API", "review PR for api"));
        assert!(similar("Rotate the production key", "rotate production key"));
        assert!(!similar("Review the API PR", "Buy coffee"));
    }

    #[test]
    fn importance_order() {
        let normal = item(1);
        let mut urgent = item(2);
        urgent.priority = Some("urgent".into());
        let mut blocking = item(3);
        blocking.blocking = true;
        let mut overdue = item(4);
        overdue.due = Some(dates::add_days(&today(), -1));
        let mut done = item(5);
        done.status = "done".into();
        done.priority = Some("urgent".into());
        let mut v = [done, normal, blocking, overdue, urgent];
        v.sort_by(cmp);
        assert_eq!(v.iter().map(|i| i.id).collect::<Vec<_>>(), [2, 4, 3, 1, 5]);
    }

    #[test]
    fn old_undated_items_expire() {
        let mut i = item(1);
        assert!(!is_expired(&i));
        i.created_at = "2000-01-01T00:00:00.000Z".into();
        assert!(is_expired(&i));
        i.due = Some(today());
        assert!(!is_expired(&i));
    }
}
