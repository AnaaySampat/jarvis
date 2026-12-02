//! Port of `src/brain/orchestration.ts`: which calls may overlap, and when a turn
//! earns more rounds.

/// Only reads with concrete inputs and no device UI state may overlap.
const INDEPENDENT_READS: [&str; 8] = [
    "get_weather",
    "get_news",
    "web_search",
    "read_webpage",
    "get_time",
    "get_day",
    "read_file",
    "list_directory",
];

/// May this tool run in parallel with other reads?
pub fn parallel_read(name: &str) -> bool {
    INDEPENDENT_READS.contains(&name)
}

/// Extend only after a new, successful step; explicit scoped budgets stay exact.
pub fn progressing(signatures: &[String], successful: &[String]) -> bool {
    successful.iter().any(|sig| !signatures.contains(sig))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_independent_reads_overlap() {
        assert!(parallel_read("get_weather"));
        assert!(!parallel_read("send_message"));
    }

    #[test]
    fn progress_needs_a_signature_not_seen_before() {
        let seen = vec!["a".to_string()];
        assert!(progressing(&seen, &["b".to_string()]));
        assert!(!progressing(&seen, &["a".to_string()]));
        assert!(!progressing(&seen, &[]));
    }
}
