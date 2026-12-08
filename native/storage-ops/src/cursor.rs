use rusqlite::types::{ToSql, ToSqlOutput};

#[derive(Debug, Clone, PartialEq)]
pub enum NumericKey {
    Int(i64),
    Float(f64),
}

impl ToSql for NumericKey {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        match self {
            NumericKey::Int(v) => v.to_sql(),
            NumericKey::Float(v) => v.to_sql(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SearchCursor {
    pub created_at: NumericKey,
    pub id: String,
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_uri_component(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn parse_js_numeric_key(s: &str) -> Option<NumericKey> {
    if s.is_empty() {
        return None;
    }
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Some(NumericKey::Int(0));
    }
    if let Ok(int_val) = trimmed.parse::<i64>() {
        return Some(NumericKey::Int(int_val));
    }
    let float_val = trimmed.parse::<f64>().ok()?;
    if !float_val.is_finite() {
        return None;
    }
    if float_val.fract() == 0.0 && float_val >= (i64::MIN as f64) && float_val <= (i64::MAX as f64) {
        Some(NumericKey::Int(float_val as i64))
    } else {
        Some(NumericKey::Float(float_val))
    }
}

/// Mirrors `decodeSearchCursor` + `parseCursor(raw, asNumericKey)`.
pub fn decode_search_cursor(raw: &str) -> Result<SearchCursor, String> {
    let invalid = || "VALIDATION_ERROR: Invalid message search cursor".to_string();
    if raw.is_empty() {
        return Err(invalid());
    }
    let sep = raw.find(':').ok_or_else(invalid)?;
    let key_str = &raw[..sep];
    let id = &raw[sep + 1..];
    if key_str.is_empty() || id.is_empty() {
        return Err(invalid());
    }
    let decoded_key = decode_uri_component(key_str).ok_or_else(invalid)?;
    let created_at = parse_js_numeric_key(&decoded_key).ok_or_else(invalid)?;
    Ok(SearchCursor {
        created_at,
        id: id.to_string(),
    })
}

pub fn encode_search_cursor(created_at: i64, id: &str) -> String {
    format!("{created_at}:{id}")
}

/// Howard Hinnant's `civil_from_days` algorithm (UTC).
/// Exact match for `new Date(ms).toISOString()`.
pub fn timestamp_to_iso(ms: i64) -> String {
    let total_secs = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);

    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = y + if m <= 2 { 1 } else { 0 };

    if (0..=9999).contains(&year) {
        format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
    } else if year < 0 {
        format!("-{:06}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z", -year)
    } else {
        format!("+{year:06}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
    }
}

fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + (doe as i64) - 719_468)
}

/// Parses ISO-8601 date/datetime strings into epoch milliseconds (mirrors `Date.parse`).
pub fn parse_iso_timestamp_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let days = days_from_civil(year, month, day)?;

    if s.len() == 10 {
        return Some(days * 86_400_000);
    }

    if bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ' {
        return None;
    }
    let time_part = &s[11..];
    if time_part.len() < 5 || time_part.as_bytes()[2] != b':' {
        return None;
    }
    let hour: i64 = time_part[0..2].parse().ok()?;
    let minute: i64 = time_part[3..5].parse().ok()?;
    if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) {
        return None;
    }

    let mut rest = &time_part[5..];
    let mut second: i64 = 0;
    let mut millis: i64 = 0;

    if let Some(after_colon) = rest.strip_prefix(':') {
        if after_colon.len() < 2 {
            return None;
        }
        second = after_colon[0..2].parse().ok()?;
        if !(0..=59).contains(&second) {
            return None;
        }
        rest = &after_colon[2..];

        if let Some(after_dot) = rest.strip_prefix('.') {
            let frac_len = after_dot.bytes().take_while(|b| b.is_ascii_digit()).count();
            if frac_len == 0 {
                return None;
            }
            let frac_str = &after_dot[..frac_len];
            let mut scale_ms: i64 = 0;
            for (idx, b) in frac_str.bytes().take(3).enumerate() {
                let digit = (b - b'0') as i64;
                let weight = match idx {
                    0 => 100,
                    1 => 10,
                    _ => 1,
                };
                scale_ms += digit * weight;
            }
            millis = scale_ms;
            rest = &after_dot[frac_len..];
        }
    }

    let tz_offset_ms: i64 = if rest.is_empty() || rest == "Z" || rest == "z" {
        0
    } else if rest.starts_with('+') || rest.starts_with('-') {
        let sign: i64 = if rest.starts_with('+') { 1 } else { -1 };
        let tz = &rest[1..];
        let (tz_h, tz_m) = if tz.len() == 5 && tz.as_bytes()[2] == b':' {
            (tz[0..2].parse::<i64>().ok()?, tz[3..5].parse::<i64>().ok()?)
        } else if tz.len() == 4 {
            (tz[0..2].parse::<i64>().ok()?, tz[2..4].parse::<i64>().ok()?)
        } else {
            return None;
        };
        if !(0..=23).contains(&tz_h) || !(0..=59).contains(&tz_m) {
            return None;
        }
        sign * (tz_h * 3_600 + tz_m * 60) * 1_000
    } else {
        return None;
    };

    let utc_ms = days * 86_400_000 + (hour * 3_600 + minute * 60 + second) * 1_000 + millis - tz_offset_ms;
    Some(utc_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_roundtrip_and_validation() {
        assert_eq!(encode_search_cursor(100, "m-1"), "100:m-1");
        let parsed = decode_search_cursor("100:m-1").unwrap();
        assert_eq!(parsed.created_at, NumericKey::Int(100));
        assert_eq!(parsed.id, "m-1");

        // ID containing colons
        let parsed_colon = decode_search_cursor("250:topic:msg:1").unwrap();
        assert_eq!(parsed_colon.id, "topic:msg:1");

        // Rejects malformed
        assert!(decode_search_cursor("").is_err());
        assert!(decode_search_cursor("not-a-cursor").is_err());
        assert!(decode_search_cursor("abc:m-1").is_err());
        assert!(decode_search_cursor(":m-1").is_err());
        assert!(decode_search_cursor("100:").is_err());
    }

    #[test]
    fn iso_timestamp_matches_js_date() {
        assert_eq!(timestamp_to_iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(timestamp_to_iso(100), "1970-01-01T00:00:00.100Z");
        assert_eq!(timestamp_to_iso(1_746_057_600_000), "2025-05-01T00:00:00.000Z");
        assert_eq!(parse_iso_timestamp_ms("1970-01-01T00:00:00.250Z"), Some(250));
        assert_eq!(parse_iso_timestamp_ms("2026-05-01T08:00:00+08:00"), parse_iso_timestamp_ms("2026-05-01T00:00:00Z"));
        assert_eq!(parse_iso_timestamp_ms("invalid"), None);
    }
}
