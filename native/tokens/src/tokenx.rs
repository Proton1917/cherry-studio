/// Exact Rust port of `tokenx@1.2.1`'s `estimateTokenCount` heuristic.
/// Single-pass over UTF-8 with zero regex and zero heap allocation.

#[inline]
pub(crate) fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'..='\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

#[inline]
fn is_punctuation(c: char) -> bool {
    matches!(
        c,
        '.' | ','
            | '!'
            | '?'
            | ';'
            | '('
            | ')'
            | '{'
            | '}'
            | '['
            | ']'
            | '<'
            | '>'
            | ':'
            | '/'
            | '\\'
            | '|'
            | '@'
            | '#'
            | '$'
            | '%'
            | '^'
            | '&'
            | '*'
            | '+'
            | '='
            | '`'
            | '~'
            | '_'
            | '-'
    )
}

#[inline]
fn is_cjk(c: char) -> bool {
    matches!(
        c,
        '\u{4E00}'..='\u{9FFF}'
            | '\u{3400}'..='\u{4DBF}'
            | '\u{3000}'..='\u{303F}'
            | '\u{FF00}'..='\u{FFEF}'
            | '\u{30A0}'..='\u{30FF}'
            | '\u{2E80}'..='\u{2EFF}'
            | '\u{31C0}'..='\u{31EF}'
            | '\u{3200}'..='\u{32FF}'
            | '\u{3300}'..='\u{33FF}'
            | '\u{AC00}'..='\u{D7AF}'
            | '\u{1100}'..='\u{11FF}'
            | '\u{3130}'..='\u{318F}'
            | '\u{A960}'..='\u{A97F}'
            | '\u{D7B0}'..='\u{D7FF}'
    )
}

#[inline]
fn is_alphanumeric(c: char) -> bool {
    matches!(
        c,
        'a'..='z'
            | 'A'..='Z'
            | '0'..='9'
            | '\u{00C0}'..='\u{00D6}'
            | '\u{00D8}'..='\u{00F6}'
            | '\u{00F8}'..='\u{00FF}'
    )
}

#[inline]
fn is_german_char(c: char) -> bool {
    matches!(c, 'ä' | 'Ä' | 'ö' | 'Ö' | 'ü' | 'Ü' | 'ß' | 'ẞ')
}

#[inline]
fn is_romance_char(c: char) -> bool {
    matches!(
        c,
        'é' | 'É'
            | 'è'
            | 'È'
            | 'ê'
            | 'Ê'
            | 'ë'
            | 'Ë'
            | 'à'
            | 'À'
            | 'â'
            | 'Â'
            | 'î'
            | 'Î'
            | 'ï'
            | 'Ï'
            | 'ô'
            | 'Ô'
            | 'û'
            | 'Û'
            | 'ù'
            | 'Ù'
            | 'ü'
            | 'Ü'
            | 'ÿ'
            | 'Ÿ'
            | 'ç'
            | 'Ç'
            | 'œ'
            | 'Œ'
            | 'æ'
            | 'Æ'
            | 'á'
            | 'Á'
            | 'í'
            | 'Í'
            | 'ó'
            | 'Ó'
            | 'ú'
            | 'Ú'
            | 'ñ'
            | 'Ñ'
    )
}

#[inline]
fn is_slavic_char(c: char) -> bool {
    matches!(
        c,
        'ą' | 'Ą'
            | 'ć'
            | 'Ć'
            | 'ę'
            | 'Ę'
            | 'ł'
            | 'Ł'
            | 'ń'
            | 'Ń'
            | 'ó'
            | 'Ó'
            | 'ś'
            | 'Ś'
            | 'ź'
            | 'Ź'
            | 'ż'
            | 'Ż'
            | 'ě'
            | 'Ě'
            | 'š'
            | 'Š'
            | 'č'
            | 'Č'
            | 'ř'
            | 'Ř'
            | 'ž'
            | 'Ž'
            | 'ý'
            | 'Ý'
            | 'ů'
            | 'Ů'
            | 'ú'
            | 'Ú'
            | 'ď'
            | 'Ď'
            | 'ť'
            | 'Ť'
            | 'ň'
            | 'Ň'
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SegKind {
    Whitespace,
    Punctuation,
    Other,
}

#[inline]
fn char_kind(c: char) -> SegKind {
    if is_js_whitespace(c) {
        SegKind::Whitespace
    } else if is_punctuation(c) {
        SegKind::Punctuation
    } else {
        SegKind::Other
    }
}

fn score_other_segment(seg: &str) -> usize {
    let mut has_cjk = false;
    let mut all_ascii_digits = true;
    let mut all_alnum = true;
    let mut has_german = false;
    let mut has_romance = false;
    let mut has_slavic = false;
    let mut char_count: usize = 0;
    let mut utf16_len: usize = 0;

    for c in seg.chars() {
        char_count += 1;
        utf16_len += c.len_utf16();
        if is_cjk(c) {
            has_cjk = true;
        }
        if !c.is_ascii_digit() {
            all_ascii_digits = false;
        }
        if !is_alphanumeric(c) {
            all_alnum = false;
        } else {
            if is_german_char(c) {
                has_german = true;
            }
            if is_romance_char(c) {
                has_romance = true;
            }
            if is_slavic_char(c) {
                has_slavic = true;
            }
        }
    }

    if has_cjk {
        return char_count;
    }
    if all_ascii_digits {
        return 1;
    }
    if utf16_len <= 3 {
        return 1;
    }
    if all_alnum {
        let chars_per_token = if has_german || has_romance {
            3.0
        } else if has_slavic {
            3.5
        } else {
            6.0
        };
        return (utf16_len as f64 / chars_per_token).ceil() as usize;
    }
    char_count
}

fn score_punctuation_segment(utf16_len: usize) -> usize {
    if utf16_len <= 3 {
        1
    } else {
        utf16_len.div_ceil(2)
    }
}

pub fn estimate_tokenx(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }

    let mut total: usize = 0;
    let mut iter = text.char_indices();
    let Some((mut seg_start, first_char)) = iter.next() else {
        return 0;
    };
    let mut kind = char_kind(first_char);
    let mut punct_utf16_len = if kind == SegKind::Punctuation {
        first_char.len_utf16()
    } else {
        0
    };

    for (idx, c) in iter {
        let next_kind = char_kind(c);
        if next_kind == kind {
            if kind == SegKind::Punctuation {
                punct_utf16_len += c.len_utf16();
            }
            continue;
        }

        match kind {
            SegKind::Whitespace => {}
            SegKind::Punctuation => total += score_punctuation_segment(punct_utf16_len),
            SegKind::Other => total += score_other_segment(&text[seg_start..idx]),
        }

        seg_start = idx;
        kind = next_kind;
        punct_utf16_len = if kind == SegKind::Punctuation {
            c.len_utf16()
        } else {
            0
        };
    }

    match kind {
        SegKind::Whitespace => {}
        SegKind::Punctuation => total += score_punctuation_segment(punct_utf16_len),
        SegKind::Other => total += score_other_segment(&text[seg_start..]),
    }

    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_whitespace() {
        assert_eq!(estimate_tokenx(""), 0);
        assert_eq!(estimate_tokenx("   \n\t\r\u{00A0}\u{3000} "), 0);
    }

    #[test]
    fn handles_punctuation_runs() {
        assert_eq!(estimate_tokenx("..."), 1);
        assert_eq!(estimate_tokenx("...."), 2);
        assert_eq!(estimate_tokenx("....."), 3);
    }
}
