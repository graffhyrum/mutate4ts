---
"@graffhyrum/mutate4ts": patch
---

Fix concurrency and cache correctness issues found in review: stop sibling workers on failure, keep cache flushes and coverage keys consistent, restrict bail injection to Bun commands, make report output deterministic, and tighten gate and benchmark error handling.
