use std::sync::OnceLock;

use regex::{Regex, RegexBuilder};

const SEARCH_SNIPPET_CONTEXT_LINES: usize = 1;
const SEARCH_SNIPPET_MAX_LINES: usize = 12;
const SEARCH_SNIPPET_MAX_LINE_LENGTH: usize = 160;
const SEARCH_SNIPPET_LINE_FRAGMENT_RADIUS: usize = 40;
const SEARCH_SNIPPET_MAX_LINE_FRAGMENTS: usize = 3;

struct MarkdownRegexes {
    fenced_code: Regex,
    image: Regex,
    link: Regex,
    bold: Regex,
    italic: Regex,
    inline_code: Regex,
    heading: Regex,
    html_tag: Regex,
}

fn markdown_regexes() -> &'static MarkdownRegexes {
    static REGEXES: OnceLock<MarkdownRegexes> = OnceLock::new();
    REGEXES.get_or_init(|| MarkdownRegexes {
        fenced_code: Regex::new(r"(?s)```(?:[^\n]*\n)?(.*?)```").unwrap(),
        image: Regex::new(r"!\[([^\r\n]*?)\]\(([^\r\n]*?)\)").unwrap(),
        link: Regex::new(r"\[([^\r\n]*?)\]\(([^\r\n]*?)\)").unwrap(),
        bold: Regex::new(r"\*\*([^\r\n]*?)\*\*").unwrap(),
        italic: Regex::new(r"\*([^\r\n]*?)\*").unwrap(),
        inline_code: Regex::new(r"`([^\r\n]*?)`").unwrap(),
        heading: Regex::new(r"(?m)^#{1,6}\s").unwrap(),
        html_tag: Regex::new(r"<[^>]*>").unwrap(),
    })
}

fn is_js_whitespace(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

/// Mirrors `splitKeywordsToTerms` in `src/shared/utils/keywordSearch.ts`.
pub fn split_keywords_to_terms(keywords: &str) -> Vec<String> {
    let input = keywords.trim_matches(is_js_whitespace);
    if input.is_empty() {
        return Vec::new();
    }

    let mut terms = Vec::new();
    let mut chars = input.char_indices().peekable();

    while let Some(&(start, ch)) = chars.peek() {
        if is_js_whitespace(ch) {
            chars.next();
            continue;
        }

        let raw_term = if ch == '"' || ch == '\'' {
            let quote = ch;
            chars.next(); // consume opening quote
            let content_start = chars.peek().map(|&(idx, _)| idx).unwrap_or(input.len());
            let mut content_end = input.len();
            while let Some(&(idx, c)) = chars.peek() {
                if c == quote {
                    content_end = idx;
                    chars.next(); // consume closing quote
                    break;
                }
                chars.next();
            }
            &input[content_start..content_end]
        } else {
            let mut token_end = input.len();
            while let Some(&(idx, c)) = chars.peek() {
                if is_js_whitespace(c) {
                    token_end = idx;
                    break;
                }
                chars.next();
            }
            &input[start..token_end]
        };

        let trimmed = raw_term.trim_matches(is_js_whitespace);
        if !trimmed.is_empty() {
            terms.push(trimmed.to_lowercase());
        }
    }

    terms
}

/// Mirrors `stripMarkdownFormatting` in `src/main/utils/searchSnippet.ts`.
pub fn strip_markdown_formatting(text: &str) -> String {
    use std::borrow::Cow;

    let re = markdown_regexes();
    let mut s: Cow<'_, str> = Cow::Borrowed(text);
    if s.contains("```") {
        s = Cow::Owned(re.fenced_code.replace_all(&s, "$1").into_owned());
    }
    if s.contains("![") {
        s = Cow::Owned(re.image.replace_all(&s, "$1").into_owned());
    }
    if s.contains('[') {
        s = Cow::Owned(re.link.replace_all(&s, "$1").into_owned());
    }
    if s.contains("**") {
        s = Cow::Owned(re.bold.replace_all(&s, "$1").into_owned());
    }
    if s.contains('*') {
        s = Cow::Owned(re.italic.replace_all(&s, "$1").into_owned());
    }
    if s.contains('`') {
        s = Cow::Owned(re.inline_code.replace_all(&s, "$1").into_owned());
    }
    if s.contains('#') {
        s = Cow::Owned(re.heading.replace_all(&s, "").into_owned());
    }
    if s.contains('<') {
        s = Cow::Owned(re.html_tag.replace_all(&s, "").into_owned());
    }
    s.into_owned()
}

pub fn compile_substring_regexes(terms: &[String]) -> Vec<Regex> {
    terms
        .iter()
        .filter(|term| !term.is_empty())
        .filter_map(|term| {
            RegexBuilder::new(&regex::escape(term))
                .case_insensitive(true)
                .build()
                .ok()
        })
        .collect()
}

pub fn matches_all_regexes(plain_text: &str, regexes: &[Regex]) -> bool {
    regexes.iter().all(|re| re.is_match(plain_text))
}

fn merge_ranges(ranges: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by_key(|r| r.0);
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(sorted.len());
    for (start, end) in sorted {
        if let Some(last) = merged.last_mut() {
            if start <= last.1.saturating_add(1) {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

fn utf16_slice(units: &[u16], start: usize, end: usize) -> String {
    let s = start.min(units.len());
    let e = end.min(units.len());
    if s >= e {
        return String::new();
    }
    String::from_utf16_lossy(&units[s..e])
}

/// Builds a byte-offset -> UTF-16 code unit offset lookup table for `line`.
fn build_byte_to_utf16_map(line: &str) -> Vec<usize> {
    let mut map = vec![0usize; line.len() + 1];
    let mut u16_pos = 0usize;
    for (byte_idx, ch) in line.char_indices() {
        map[byte_idx] = u16_pos;
        u16_pos += ch.len_utf16();
    }
    map[line.len()] = u16_pos;
    map
}

fn build_line_snippet(line: &str, regexes: &[Regex]) -> String {
    let units: Vec<u16> = line.encode_utf16().collect();
    let line_len = units.len();
    if line_len <= SEARCH_SNIPPET_MAX_LINE_LENGTH {
        return line.to_string();
    }

    let byte_to_u16 = build_byte_to_utf16_map(line);
    let mut match_ranges: Vec<(usize, usize)> = Vec::new();
    for re in regexes {
        for m in re.find_iter(line) {
            match_ranges.push((byte_to_u16[m.start()], byte_to_u16[m.end()]));
        }
    }

    if match_ranges.is_empty() {
        let prefix = utf16_slice(&units, 0, SEARCH_SNIPPET_MAX_LINE_LENGTH);
        return format!("{prefix}...");
    }

    let expanded_ranges: Vec<(usize, usize)> = match_ranges
        .into_iter()
        .map(|(start, end)| {
            (
                start.saturating_sub(SEARCH_SNIPPET_LINE_FRAGMENT_RADIUS),
                (end + SEARCH_SNIPPET_LINE_FRAGMENT_RADIUS).min(line_len),
            )
        })
        .collect();
    let merged_ranges = merge_ranges(&expanded_ranges);
    let limited_len = merged_ranges.len().min(SEARCH_SNIPPET_MAX_LINE_FRAGMENTS);
    let limited_ranges = &merged_ranges[..limited_len];

    let fragments: Vec<String> = limited_ranges
        .iter()
        .map(|&(start, end)| utf16_slice(&units, start, end))
        .collect();
    let mut result = fragments.join(" ... ");

    if limited_ranges[0].0 > 0 {
        result = format!("...{result}");
    }
    if limited_ranges[limited_ranges.len() - 1].1 < line_len {
        result.push_str("...");
    }
    if merged_ranges.len() > SEARCH_SNIPPET_MAX_LINE_FRAGMENTS {
        result.push_str("...");
    }

    let result_units: Vec<u16> = result.encode_utf16().collect();
    if result_units.len() > SEARCH_SNIPPET_MAX_LINE_LENGTH {
        let prefix = utf16_slice(&result_units, 0, SEARCH_SNIPPET_MAX_LINE_LENGTH);
        result = format!("{prefix}...");
    }
    result
}

/// Mirrors `buildSearchSnippet(text, terms, 'substring')` in `src/main/utils/searchSnippet.ts`.
pub fn build_search_snippet_from_plain(plain_text: &str, regexes: &[Regex]) -> String {
    let normalized = plain_text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    if lines.is_empty() {
        return String::new();
    }

    let mut matched_line_indexes: Vec<usize> = Vec::new();
    if !regexes.is_empty() {
        for (i, line) in lines.iter().enumerate() {
            if regexes.iter().any(|re| re.is_match(line)) {
                matched_line_indexes.push(i);
            }
        }
    }

    let ranges: Vec<(usize, usize)> = if !matched_line_indexes.is_empty() {
        let expanded: Vec<(usize, usize)> = matched_line_indexes
            .into_iter()
            .map(|idx| {
                (
                    idx.saturating_sub(SEARCH_SNIPPET_CONTEXT_LINES),
                    (idx + SEARCH_SNIPPET_CONTEXT_LINES).min(lines.len() - 1),
                )
            })
            .collect();
        merge_ranges(&expanded)
    } else {
        vec![(0, (lines.len() - 1).min(SEARCH_SNIPPET_MAX_LINES - 1))]
    };

    let mut output_lines: Vec<String> = Vec::new();
    let mut truncated = false;

    if ranges[0].0 > 0 {
        output_lines.push("...".to_string());
    }

    for &(start, end) in &ranges {
        if output_lines.len() >= SEARCH_SNIPPET_MAX_LINES {
            truncated = true;
            break;
        }
        if !output_lines.is_empty() && output_lines.last().map(String::as_str) != Some("...") {
            output_lines.push("...".to_string());
        }
        for line in &lines[start..=end] {
            if output_lines.len() >= SEARCH_SNIPPET_MAX_LINES {
                truncated = true;
                break;
            }
            output_lines.push(build_line_snippet(line, regexes));
        }
        if truncated {
            break;
        }
    }

    if (truncated || ranges[ranges.len() - 1].1 < lines.len() - 1)
        && output_lines.last().map(String::as_str) != Some("...")
    {
        output_lines.push("...".to_string());
    }

    output_lines.join("\n")
}

pub fn build_search_snippet(text: &str, terms: &[String]) -> String {
    let plain = strip_markdown_formatting(text);
    let regexes = compile_substring_regexes(terms);
    build_search_snippet_from_plain(&plain, &regexes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_quoted_and_unquoted_terms() {
        assert_eq!(split_keywords_to_terms("   "), Vec::<String>::new());
        assert_eq!(split_keywords_to_terms("Alpha Needle"), vec!["alpha", "needle"]);
        assert_eq!(
            split_keywords_to_terms(r#""Hello World" 'foo bar' baz"#),
            vec!["hello world", "foo bar", "baz"]
        );
        assert_eq!(split_keywords_to_terms("50% 50_ C#"), vec!["50%", "50_", "c#"]);
    }

    #[test]
    fn strips_markdown_identically() {
        assert_eq!(
            strip_markdown_formatting("**needle** [docs](https://example.com) `code` <span>markup</span>"),
            "needle docs code markup"
        );
        assert_eq!(strip_markdown_formatting("我在用 C# 写一个爬虫"), "我在用 C# 写一个爬虫");
        assert_eq!(
            strip_markdown_formatting("# 标题一\n## 标题二\n正文"),
            "标题一\n标题二\n正文"
        );
        assert_eq!(
            strip_markdown_formatting("####### 七个井号不是标题"),
            "####### 七个井号不是标题"
        );
    }

    #[test]
    fn builds_long_line_snippet_with_emoji_utf16_counts() {
        let line = format!("{}🚀needle{}", "a".repeat(90), "b".repeat(90));
        let snippet = build_search_snippet(&line, &["needle".to_string()]);
        assert!(snippet.contains("🚀needle"));
        assert!(snippet.starts_with("..."));
        assert!(snippet.ends_with("..."));
    }
}
