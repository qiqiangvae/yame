//! Line diff for two response bodies — the Rust half of a pair whose
//! TypeScript half is `src/lib/textDiff.ts`. The normalisation rule (sorted
//! object keys, 2-space indent, numbers by JSON value) is defined once in
//! `docs/07-response.md` §8; both implementations are held to the same
//! fixtures in `e2e/parity/cases.json` (`diff`), because the rule cannot be
//! shared as code.
//!
//! shortcut: an integral float prints as an integer (`1.0` → `1`), but an
//! integer past 2^53 and a float at or beyond 9.2e18 are printed by each
//! language's own number formatter and can judge as different. Upgrade to an
//! ECMA-262 number formatter if bodies ever carry them.

use serde::Serialize;
use serde_json::{Map, Number, Value};
use std::collections::HashMap;

/// Bodies longer than this many UTF-16 code units skip normalisation.
pub const RAW_LIMIT: usize = 1_048_576;
const MAX_LCS_CELLS: usize = 250_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    /// 1-based line number in that side's source text.
    pub no: usize,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: &'static str,
    pub left: Option<DiffLine>,
    pub right: Option<DiffLine>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    /// Derived once here so a JSON `same` and an exit code cannot disagree.
    pub same: bool,
    pub added: usize,
    pub removed: usize,
    pub equal: usize,
    /// Both bodies were JSON and compared in stable, sorted-key form.
    pub canonical: bool,
    /// A side exceeded [`RAW_LIMIT`]; compared as raw text.
    pub raw: bool,
    /// At least one block was too large to align line by line.
    pub coarse: bool,
    pub rows: Vec<DiffRow>,
}

pub fn diff_body(left: &str, right: &str) -> Diff {
    let raw = utf16_len(left) > RAW_LIMIT || utf16_len(right) > RAW_LIMIT;
    let mut canonical = false;
    let (left_text, right_text) = if raw {
        (left.to_string(), right.to_string())
    } else if let (Some(a), Some(b)) = (canonical_json(left), canonical_json(right)) {
        canonical = true;
        (a, b)
    } else {
        (left.to_string(), right.to_string())
    };

    let a_lines = split_lines(&left_text);
    let b_lines = split_lines(&right_text);
    let a_keys: Vec<&str> = a_lines.iter().map(String::as_str).collect();
    let b_keys: Vec<&str> = b_lines.iter().map(String::as_str).collect();

    let mut ops = Vec::with_capacity(a_lines.len() + b_lines.len());
    let mut coarse = false;
    align(
        (0, a_keys.len()),
        (0, b_keys.len()),
        &a_keys,
        &b_keys,
        &mut ops,
        &mut coarse,
    );

    let mut state = Rows::default();
    for op in &ops {
        match *op {
            Op::Equal(a, b) => {
                state.flush(&a_lines, &b_lines);
                state.rows.push(DiffRow {
                    kind: "equal",
                    left: Some(line(&a_lines, a)),
                    right: Some(line(&b_lines, b)),
                });
                state.equal += 1;
            }
            Op::Del(a) => state.pending_del.push(a),
            Op::Add(b) => state.pending_add.push(b),
        }
    }
    state.flush(&a_lines, &b_lines);

    Diff {
        same: state.added == 0 && state.removed == 0,
        added: state.added,
        removed: state.removed,
        equal: state.equal,
        canonical,
        raw,
        coarse,
        rows: state.rows,
    }
}

/// Change blocks pair one removed line with one added line, left to right;
/// whatever is left over keeps one side empty.
#[derive(Default)]
struct Rows {
    rows: Vec<DiffRow>,
    added: usize,
    removed: usize,
    equal: usize,
    pending_del: Vec<usize>,
    pending_add: Vec<usize>,
}

impl Rows {
    fn flush(&mut self, a_lines: &[String], b_lines: &[String]) {
        let dels = std::mem::take(&mut self.pending_del);
        let adds = std::mem::take(&mut self.pending_add);
        for index in 0..dels.len().max(adds.len()) {
            match (dels.get(index), adds.get(index)) {
                (Some(&a), Some(&b)) => {
                    self.rows.push(DiffRow {
                        kind: "change",
                        left: Some(line(a_lines, a)),
                        right: Some(line(b_lines, b)),
                    });
                    self.added += 1;
                    self.removed += 1;
                }
                (Some(&a), None) => {
                    self.rows.push(DiffRow {
                        kind: "del",
                        left: Some(line(a_lines, a)),
                        right: None,
                    });
                    self.removed += 1;
                }
                (None, Some(&b)) => {
                    self.rows.push(DiffRow {
                        kind: "add",
                        left: None,
                        right: Some(line(b_lines, b)),
                    });
                    self.added += 1;
                }
                (None, None) => break,
            }
        }
    }
}

fn line(lines: &[String], index: usize) -> DiffLine {
    DiffLine {
        no: index + 1,
        text: lines[index].clone(),
    }
}

/// Sorted-key JSON in 2-space form, or `None` when the text is not JSON.
fn canonical_json(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let value: Value = serde_json::from_str(trimmed).ok()?;
    serde_json::to_string_pretty(&normalize(&value)).ok()
}

fn normalize(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(normalize).collect()),
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let sorted: Map<String, Value> =
                keys.into_iter().map(|key| (key.clone(), normalize(&map[key]))).collect();
            Value::Object(sorted)
        }
        Value::Number(number) => Value::Number(js_number(number)),
        other => other.clone(),
    }
}

/// `1.0` and `1` are one JSON value; JS prints both as `1`.
fn js_number(number: &Number) -> Number {
    if number.as_i64().is_some() || number.as_u64().is_some() {
        return number.clone();
    }
    match number.as_f64() {
        Some(value) if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 => {
            Number::from(value as i64)
        }
        _ => number.clone(),
    }
}

fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

fn split_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(str::to_string)
        .collect()
}

#[derive(Clone, Copy)]
enum Op {
    Equal(usize, usize),
    Del(usize),
    Add(usize),
}

/// Emits one range pair. Common prefix and suffix are matched first, the
/// unique lines between them become anchors, and only the gaps go through LCS.
fn align(
    (a_start, a_end): (usize, usize),
    (b_start, b_end): (usize, usize),
    a_keys: &[&str],
    b_keys: &[&str],
    out: &mut Vec<Op>,
    coarse: &mut bool,
) {
    let (mut a, mut b) = (a_start, b_start);
    while a < a_end && b < b_end && a_keys[a] == b_keys[b] {
        out.push(Op::Equal(a, b));
        a += 1;
        b += 1;
    }

    let (mut a_tail, mut b_tail) = (a_end, b_end);
    let mut tail = Vec::new();
    while a_tail > a && b_tail > b && a_keys[a_tail - 1] == b_keys[b_tail - 1] {
        a_tail -= 1;
        b_tail -= 1;
        tail.push(Op::Equal(a_tail, b_tail));
    }

    if a >= a_tail || b >= b_tail {
        for i in a..a_tail {
            out.push(Op::Del(i));
        }
        for j in b..b_tail {
            out.push(Op::Add(j));
        }
    } else if let Some(anchors) = find_anchors((a, a_tail), (b, b_tail), a_keys, b_keys) {
        let (mut ai, mut bi) = (a, b);
        for (anchor_a, anchor_b) in anchors {
            align((ai, anchor_a), (bi, anchor_b), a_keys, b_keys, out, coarse);
            out.push(Op::Equal(anchor_a, anchor_b));
            ai = anchor_a + 1;
            bi = anchor_b + 1;
        }
        align((ai, a_tail), (bi, b_tail), a_keys, b_keys, out, coarse);
    } else if (a_tail - a) * (b_tail - b) <= MAX_LCS_CELLS {
        lcs((a, a_tail), (b, b_tail), a_keys, b_keys, out);
    } else {
        *coarse = true;
        for i in a..a_tail {
            out.push(Op::Del(i));
        }
        for j in b..b_tail {
            out.push(Op::Add(j));
        }
    }

    // `tail` was filled from the end, so replay it backwards.
    for op in tail.into_iter().rev() {
        out.push(op);
    }
}

/// Lines that occur exactly once on both sides, ordered as a longest
/// increasing subsequence of their B positions.
fn find_anchors(
    (a_start, a_end): (usize, usize),
    (b_start, b_end): (usize, usize),
    a_keys: &[&str],
    b_keys: &[&str],
) -> Option<Vec<(usize, usize)>> {
    let unique_a = unique_positions(&a_keys[a_start..a_end]);
    let unique_b = unique_positions(&b_keys[b_start..b_end]);
    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for (key, a) in &unique_a {
        let Some(a) = a else { continue };
        let Some(b) = unique_b.get(key).copied().flatten() else {
            continue;
        };
        pairs.push((a_start + *a, b_start + b));
    }
    if pairs.is_empty() {
        return None;
    }
    pairs.sort_by_key(|pair| pair.0);
    Some(longest_increasing(pairs))
}

/// Position of a line that occurs exactly once in the slice; `None` marks a
/// repeated line. Positions are relative to the slice start.
fn unique_positions<'a>(keys: &'a [&'a str]) -> HashMap<&'a str, Option<usize>> {
    let mut seen: HashMap<&str, Option<usize>> = HashMap::new();
    for (index, key) in keys.iter().enumerate() {
        match seen.get_mut(key) {
            Some(slot) => *slot = None,
            None => {
                seen.insert(key, Some(index));
            }
        }
    }
    seen
}

/// Patience-style LIS over the B coordinate; returns the winning pairs.
fn longest_increasing(pairs: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    let mut tails: Vec<usize> = Vec::new();
    let mut tail_index: Vec<usize> = Vec::new();
    let mut previous: Vec<Option<usize>> = vec![None; pairs.len()];
    for (index, pair) in pairs.iter().enumerate() {
        let value = pair.1;
        let low = tails.partition_point(|tail| *tail < value);
        if low > 0 {
            previous[index] = Some(tail_index[low - 1]);
        }
        if low == tails.len() {
            tails.push(value);
            tail_index.push(index);
        } else {
            tails[low] = value;
            tail_index[low] = index;
        }
    }
    let mut out = Vec::with_capacity(tails.len());
    let mut cursor = tail_index.last().copied();
    while let Some(index) = cursor {
        out.push(pairs[index]);
        cursor = previous[index];
    }
    out.reverse();
    out
}

fn lcs(
    (a_start, a_end): (usize, usize),
    (b_start, b_end): (usize, usize),
    a_keys: &[&str],
    b_keys: &[&str],
    out: &mut Vec<Op>,
) {
    let n = a_end - a_start;
    let m = b_end - b_start;
    let width = m + 1;
    let mut table = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let same = a_keys[a_start + i] == b_keys[b_start + j];
            table[i * width + j] = if same {
                1 + table[(i + 1) * width + j + 1]
            } else {
                table[(i + 1) * width + j].max(table[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if a_keys[a_start + i] == b_keys[b_start + j] {
            out.push(Op::Equal(a_start + i, b_start + j));
            i += 1;
            j += 1;
        } else if table[(i + 1) * width + j] >= table[i * width + j + 1] {
            out.push(Op::Del(a_start + i));
            i += 1;
        } else {
            out.push(Op::Add(b_start + j));
            j += 1;
        }
    }
    for index in i..n {
        out.push(Op::Del(a_start + index));
    }
    for index in j..m {
        out.push(Op::Add(b_start + index));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_text_is_all_equal() {
        let diff = diff_body("a\nb\nc", "a\nb\nc");
        assert!(diff.same);
        assert_eq!((diff.added, diff.removed, diff.equal), (0, 0, 3));
    }

    #[test]
    fn a_common_suffix_is_not_emitted_twice() {
        let left: Vec<String> = (0..200).map(|i| format!("line {i}")).collect();
        let mut right = left.clone();
        right.remove(40);
        right.insert(80, "inserted".into());
        let diff = diff_body(&left.join("\n"), &right.join("\n"));
        assert_eq!((diff.added, diff.removed), (1, 1));
        assert_eq!(diff.equal, 199, "no line is both eaten and replayed");
        let mut seen = std::collections::HashSet::new();
        for row in &diff.rows {
            let key = (row.left.as_ref().map(|l| l.no), row.right.as_ref().map(|r| r.no));
            assert!(seen.insert(key), "row {key:?} appears twice");
        }
    }

    #[test]
    fn over_the_limit_stays_raw() {
        let big = "x".repeat(RAW_LIMIT + 1);
        let diff = diff_body(&big, &big);
        assert!(diff.raw);
        assert!(!diff.canonical);
        assert!(diff.same);
    }

    #[test]
    fn binary_style_text_is_compared_verbatim() {
        let diff = diff_body("not json", "not json");
        assert!(!diff.canonical);
        assert!(!diff.raw);
        assert!(diff.same);
    }
}