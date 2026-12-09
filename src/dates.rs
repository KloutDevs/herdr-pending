// Dates in the user's timezone (PENDING_TZ, default America/Managua). Day keys are YYYY-MM-DD strings.
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;

pub const STALE_DAYS: i64 = 2; // age shown in orange
pub const EXPIRE_DAYS: i64 = 7; // age after which an item is flagged as possibly obsolete

pub fn tz() -> Tz {
    std::env::var("PENDING_TZ").ok().and_then(|s| s.parse().ok()).unwrap_or(chrono_tz::America::Managua)
}
pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn parse_iso(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&Utc))
}
pub fn today_date() -> NaiveDate {
    Utc::now().with_timezone(&tz()).date_naive()
}
pub fn today() -> String {
    key(today_date())
}
fn key(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}
fn date(k: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(k, "%Y-%m-%d").ok()
}
pub fn add_days(k: &str, n: i64) -> String {
    date(k).map(|d| key(d + Duration::days(n))).unwrap_or_else(|| k.to_string())
}
pub fn diff_days(a: &str, b: &str) -> i64 {
    match (date(a), date(b)) {
        (Some(a), Some(b)) => (a - b).num_days(),
        _ => 0,
    }
}

/// hoy, mañana, +3d, lunes..domingo, 2026-12-31, 31/12.
pub fn parse_due(raw: &str) -> Option<String> {
    let s = raw.trim().to_lowercase();
    let t = today();
    if s == "hoy" || s == "today" {
        return Some(t);
    }
    if s == "mañana" || s == "manana" || s == "tomorrow" {
        return Some(add_days(&t, 1));
    }
    if let Some(n) = s.strip_prefix('+') {
        let n = n.strip_suffix('d').unwrap_or(n);
        if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) {
            return n.parse().ok().map(|n| add_days(&t, n));
        }
    }
    if s.len() == 10 && date(&s).is_some() && s.as_bytes()[4] == b'-' {
        return Some(s);
    }
    if let Some((d, m)) = s.split_once('/') {
        let ok = |x: &str| (1..=2).contains(&x.len()) && x.chars().all(|c| c.is_ascii_digit());
        if ok(d) && ok(m) {
            return Some(format!("{}-{:0>2}-{:0>2}", &t[..4], m, d));
        }
    }
    let wd = match s.as_str() {
        "domingo" | "sunday" | "sun" => 0,
        "lunes" | "monday" | "mon" => 1,
        "martes" | "tuesday" | "tue" => 2,
        "miercoles" | "miércoles" | "wednesday" | "wed" => 3,
        "jueves" | "thursday" | "thu" => 4,
        "viernes" | "friday" | "fri" => 5,
        "sabado" | "sábado" | "saturday" | "sat" => 6,
        _ => return None,
    };
    let now = today_date().weekday().num_days_from_sunday() as i64;
    let mut n = (wd - now + 7) % 7;
    if n == 0 {
        n = 7;
    }
    Some(add_days(&t, n))
}

pub fn due_label(due: &str) -> (String, bool) {
    let d = diff_days(due, &today());
    if d < 0 {
        return (format!("overdue {}d", -d), true);
    }
    if d == 0 {
        return ("due today".into(), false);
    }
    if d == 1 {
        return ("due tomorrow".into(), false);
    }
    (format!("due {}/{}", due.get(8..10).unwrap_or(""), due.get(5..7).unwrap_or("")), false)
}

pub fn age(iso: &str) -> (String, bool) {
    let min = parse_iso(iso).map(|d| ((Utc::now() - d).num_seconds() as f64 / 60.0).round() as i64).unwrap_or(0).max(0);
    if min < 60 {
        return (format!("{min}m ago"), false);
    }
    if min < 1440 {
        return (format!("{}h ago", min / 60), false);
    }
    let d = min / 1440;
    (format!("{d}d ago"), d >= STALE_DAYS)
}

/// 08:00 of the given day in the user's timezone, as an ISO instant.
pub fn morning_of(day: &str) -> String {
    let d = date(day).unwrap_or_else(today_date);
    let local = d.and_time(NaiveTime::from_hms_opt(8, 0, 0).unwrap());
    let inst = tz()
        .from_local_datetime(&local)
        .earliest()
        .map(|x| x.with_timezone(&Utc))
        .unwrap_or_else(|| Utc.from_utc_datetime(&local));
    inst.to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub fn tomorrow_morning() -> String {
    morning_of(&add_days(&today(), 1))
}

/// "mié., 08:00"-style label for snoozed items.
pub fn short_local(iso: &str) -> String {
    let Some(d) = parse_iso(iso) else { return iso.to_string() };
    let l = d.with_timezone(&tz());
    const WD: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    format!("{}, {}", WD[l.weekday().num_days_from_sunday() as usize], l.format("%H:%M"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_arithmetic() {
        assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
        assert_eq!(diff_days("2026-03-01", "2026-02-28"), 1);
    }

    #[test]
    fn parses_relative_and_absolute_dates() {
        let t = today();
        assert_eq!(parse_due("hoy").as_deref(), Some(t.as_str()));
        assert_eq!(parse_due("Tomorrow"), Some(add_days(&t, 1)));
        assert_eq!(parse_due("+3d"), Some(add_days(&t, 3)));
        assert_eq!(parse_due("+3"), Some(add_days(&t, 3)));
        assert_eq!(parse_due("2026-12-31").as_deref(), Some("2026-12-31"));
        assert_eq!(parse_due("5/1"), Some(format!("{}-01-05", &t[..4])));
        assert_eq!(parse_due("nunca"), None);
    }

    #[test]
    fn weekdays_are_always_in_the_future() {
        for d in ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "lunes"] {
            let n = diff_days(&parse_due(d).unwrap(), &today());
            assert!((1..=7).contains(&n), "{d} -> {n}");
        }
    }

    #[test]
    fn due_labels() {
        let t = today();
        assert_eq!(due_label(&t), ("due today".to_string(), false));
        assert_eq!(due_label(&add_days(&t, 1)).0, "due tomorrow");
        assert_eq!(due_label(&add_days(&t, -2)), ("overdue 2d".to_string(), true));
    }

    #[test]
    fn morning_is_eight_local() {
        std::env::set_var("PENDING_TZ", "America/Managua"); // UTC-6, no DST
        assert_eq!(morning_of("2026-12-10"), "2026-12-10T14:00:00.000Z");
    }
}
