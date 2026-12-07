use std::collections::HashMap;

use crate::tokenx::{estimate_tokenx, is_js_whitespace};

const WINDOW_RATIO: f64 = 0.22;
const DECAY_FACTOR: f64 = 0.7;
const STRUCTURED_SEPARATOR_SCORE: f64 = 30.0;
const DELIMITER_SEPARATOR_SCORE: f64 = 100.0;

#[derive(Clone, Copy)]
struct BreakPoint {
    pos: usize,
    score: f64,
}

#[derive(Clone, Copy)]
struct CodeFenceRegion {
    start: usize,
    end: usize,
}

#[inline]
fn is_u16_whitespace(unit: u16) -> bool {
    match unit {
        0x0009..=0x000D
        | 0x0020
        | 0x00A0
        | 0x1680
        | 0x2000..=0x200A
        | 0x2028
        | 0x2029
        | 0x202F
        | 0x205F
        | 0x3000
        | 0xFEFF => true,
        _ => false,
    }
}

#[inline]
fn clamp_surrogate_boundary(u16s: &[u16], index: usize) -> usize {
    if index == 0 || index >= u16s.len() {
        return index;
    }
    let code = u16s[index];
    if (0xDC00..=0xDFFF).contains(&code) {
        let prev = u16s[index - 1];
        if (0xD800..=0xDBFF).contains(&prev) {
            return index - 1;
        }
    }
    index
}

fn unescape_separator(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.peek() {
                Some('n') => {
                    chars.next();
                    out.push('\n');
                }
                Some('t') => {
                    chars.next();
                    out.push('\t');
                }
                Some('r') => {
                    chars.next();
                    out.push('\r');
                }
                Some('\\') => {
                    chars.next();
                    out.push('\\');
                }
                _ => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn consider(best: &mut HashMap<usize, f64>, pos: usize, score: f64) {
    match best.get_mut(&pos) {
        Some(existing) => {
            if score > *existing {
                *existing = score;
            }
        }
        None => {
            best.insert(pos, score);
        }
    }
}

fn add_literal_breaks(u16s: &[u16], sep: &[u16], score: f64, best: &mut HashMap<usize, f64>) {
    if sep.is_empty() || sep.len() > u16s.len() {
        return;
    }
    let mut i = 0;
    let limit = u16s.len() - sep.len();
    while i <= limit {
        if &u16s[i..i + sep.len()] == sep {
            let next = i + sep.len();
            consider(best, next, score);
            i = next;
        } else {
            i += 1;
        }
    }
}

fn match_horizontal_rule_end(u16s: &[u16], newline_pos: usize) -> Option<usize> {
    if newline_pos + 4 >= u16s.len() {
        return None;
    }
    let c = u16s[newline_pos + 1];
    if (c != b'-' as u16 && c != b'*' as u16 && c != b'_' as u16)
        || u16s[newline_pos + 2] != c
        || u16s[newline_pos + 3] != c
    {
        return None;
    }
    // JS regex `/\n(?:---|\*\*\*|___)\s*\n/g` is greedy on `\s*`, so it consumes
    // all contiguous whitespace after the 3-char rule up to the LAST `\n` in that run.
    let mut j = newline_pos + 4;
    let mut last_nl: Option<usize> = None;
    while j < u16s.len() && is_u16_whitespace(u16s[j]) {
        if u16s[j] == b'\n' as u16 {
            last_nl = Some(j + 1);
        }
        j += 1;
    }
    last_nl
}

fn scan_structured(u16s: &[u16], sep_u16: &[u16]) -> (Vec<BreakPoint>, Vec<CodeFenceRegion>) {
    let mut best: HashMap<usize, f64> = HashMap::new();
    let mut fences: Vec<CodeFenceRegion> = Vec::new();
    let mut open_fence: Option<usize> = None;

    let mut para_next_allowed: usize = 0;
    let mut hr_next_allowed: usize = 0;

    let len = u16s.len();
    for i in 0..len {
        if u16s[i] != b'\n' as u16 {
            continue;
        }

        // Bare newline (score 1)
        consider(&mut best, i, 1.0);

        // Headings: /\n#{1..6}(?!#)/g
        if i + 1 < len && u16s[i + 1] == b'#' as u16 {
            let mut hashes = 0usize;
            while i + 1 + hashes < len && u16s[i + 1 + hashes] == b'#' as u16 && hashes < 7 {
                hashes += 1;
            }
            if (1..=6).contains(&hashes) {
                let score = match hashes {
                    1 => 100.0,
                    2 => 90.0,
                    3 => 80.0,
                    4 => 70.0,
                    5 => 60.0,
                    6 => 50.0,
                    _ => unreachable!(),
                };
                consider(&mut best, i, score);
            }
        }

        // Code fence: /\n```/g
        if i + 3 < len
            && u16s[i + 1] == b'`' as u16
            && u16s[i + 2] == b'`' as u16
            && u16s[i + 3] == b'`' as u16
        {
            consider(&mut best, i, 80.0);
            match open_fence {
                None => open_fence = Some(i),
                Some(start) => {
                    fences.push(CodeFenceRegion { start, end: i + 4 });
                    open_fence = None;
                }
            }
        }

        // Horizontal rule: /\n(?:---|\*\*\*|___)\s*\n/g (non-overlapping)
        if i >= hr_next_allowed {
            if let Some(end) = match_horizontal_rule_end(u16s, i) {
                consider(&mut best, i, 60.0);
                hr_next_allowed = end;
            }
        }

        // Paragraph boundary: /\n\n+/g (non-overlapping)
        if i >= para_next_allowed && i + 1 < len && u16s[i + 1] == b'\n' as u16 {
            consider(&mut best, i, 20.0);
            let mut end = i + 2;
            while end < len && u16s[end] == b'\n' as u16 {
                end += 1;
            }
            para_next_allowed = end;
        }

        // Unordered list item: /\n[-*]\s/g
        if i + 2 < len
            && (u16s[i + 1] == b'-' as u16 || u16s[i + 1] == b'*' as u16)
            && is_u16_whitespace(u16s[i + 2])
        {
            consider(&mut best, i, 5.0);
        }

        // Ordered list item: /\n\d+\.\s/g
        if i + 1 < len && (b'0' as u16..=b'9' as u16).contains(&u16s[i + 1]) {
            let mut j = i + 2;
            while j < len && (b'0' as u16..=b'9' as u16).contains(&u16s[j]) {
                j += 1;
            }
            if j + 1 < len && u16s[j] == b'.' as u16 && is_u16_whitespace(u16s[j + 1]) {
                consider(&mut best, i, 5.0);
            }
        }
    }

    if let Some(start) = open_fence {
        fences.push(CodeFenceRegion { start, end: len });
    }

    add_literal_breaks(u16s, sep_u16, STRUCTURED_SEPARATOR_SCORE, &mut best);

    let mut bps: Vec<BreakPoint> = best
        .into_iter()
        .map(|(pos, score)| BreakPoint { pos, score })
        .collect();
    bps.sort_unstable_by_key(|bp| bp.pos);
    (bps, fences)
}

fn scan_delimiter(u16s: &[u16], sep_u16: &[u16]) -> Vec<BreakPoint> {
    let mut best: HashMap<usize, f64> = HashMap::new();
    add_literal_breaks(u16s, sep_u16, DELIMITER_SEPARATOR_SCORE, &mut best);
    const NL_NL: [u16; 2] = [b'\n' as u16, b'\n' as u16];
    const NL: [u16; 1] = [b'\n' as u16];
    const CJK_PERIOD: [u16; 1] = [0x3002]; // '。'
    const DOT_SPACE: [u16; 2] = [b'.' as u16, b' ' as u16];
    const SPACE: [u16; 1] = [b' ' as u16];
    add_literal_breaks(u16s, &NL_NL, 20.0, &mut best);
    add_literal_breaks(u16s, &NL, 12.0, &mut best);
    add_literal_breaks(u16s, &CJK_PERIOD, 10.0, &mut best);
    add_literal_breaks(u16s, &DOT_SPACE, 8.0, &mut best);
    add_literal_breaks(u16s, &SPACE, 3.0, &mut best);

    let mut bps: Vec<BreakPoint> = best
        .into_iter()
        .map(|(pos, score)| BreakPoint { pos, score })
        .collect();
    bps.sort_unstable_by_key(|bp| bp.pos);
    bps
}

#[inline]
fn is_inside_code_fence(pos: usize, fences: &[CodeFenceRegion]) -> bool {
    fences.iter().any(|f| pos > f.start && pos < f.end)
}

fn find_best_cutoff(
    break_points: &[BreakPoint],
    target: usize,
    window_chars: usize,
    code_fences: &[CodeFenceRegion],
) -> usize {
    let window_start = target.saturating_sub(window_chars);
    let start_idx = break_points.partition_point(|bp| bp.pos < window_start);
    let mut best_score = -1.0f64;
    let mut best_pos = target;
    let window_f = window_chars as f64;

    for bp in &break_points[start_idx..] {
        if bp.pos > target {
            break;
        }
        if is_inside_code_fence(bp.pos, code_fences) {
            continue;
        }
        let normalized_distance = (target - bp.pos) as f64 / window_f;
        let score = bp.score * (1.0 - normalized_distance * normalized_distance * DECAY_FACTOR);
        if score > best_score {
            best_score = score;
            best_pos = bp.pos;
        }
    }
    best_pos
}

/// Returns flat `[start0, end0, start1, end1, ...]` UTF-16 code unit offsets.
pub fn split_text_offsets(
    text: &str,
    chunk_size: f64,
    chunk_overlap: f64,
    separator: Option<&str>,
    structured: bool,
) -> Vec<u32> {
    if text.chars().all(is_js_whitespace) {
        return Vec::new();
    }

    let chunk_size = chunk_size.max(1.0);
    let chunk_overlap = chunk_overlap.min(chunk_size - 1.0).max(0.0);
    let sep_unescaped = separator.map(unescape_separator).unwrap_or_default();
    let sep_u16: Vec<u16> = sep_unescaped.encode_utf16().collect();

    let u16s: Vec<u16> = text.encode_utf16().collect();
    let total_len = u16s.len();

    let token_count = estimate_tokenx(text).max(1);
    let chars_per_token = total_len as f64 / token_count as f64;
    let max_chars = ((chunk_size * chars_per_token).round().max(1.0)) as usize;
    let overlap_chars = ((chunk_overlap * chars_per_token).round() as usize).min(max_chars - 1);
    let window_chars = ((max_chars as f64 * WINDOW_RATIO).round() as usize).max(1);

    let (break_points, code_fences) = if structured {
        scan_structured(&u16s, &sep_u16)
    } else {
        (scan_delimiter(&u16s, &sep_u16), Vec::new())
    };

    let mut offsets: Vec<u32> = Vec::new();
    let mut cursor: usize = 0;

    while cursor < total_len {
        let mut end_pos = (cursor + max_chars).min(total_len);
        if end_pos < total_len {
            let cutoff = find_best_cutoff(&break_points, end_pos, window_chars, &code_fences);
            if cutoff > cursor && cutoff <= end_pos {
                end_pos = cutoff;
            }
            end_pos = clamp_surrogate_boundary(&u16s, end_pos);
            if end_pos == cursor {
                end_pos += 2;
            }
        }

        let mut trimmed_start = cursor;
        let mut trimmed_end = end_pos;
        while trimmed_start < trimmed_end && is_u16_whitespace(u16s[trimmed_start]) {
            trimmed_start += 1;
        }
        while trimmed_end > trimmed_start && is_u16_whitespace(u16s[trimmed_end - 1]) {
            trimmed_end -= 1;
        }
        if trimmed_start < trimmed_end {
            offsets.push(trimmed_start as u32);
            offsets.push(trimmed_end as u32);
        }

        if end_pos >= total_len {
            break;
        }
        let next_cursor = clamp_surrogate_boundary(&u16s, end_pos.saturating_sub(overlap_chars));
        cursor = if next_cursor > cursor {
            next_cursor
        } else {
            end_pos
        };
    }

    offsets
}
