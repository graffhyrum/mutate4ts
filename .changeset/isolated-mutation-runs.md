---
"@graffhyrum/mutate4ts": minor
---

Keep mutation runs out of the working tree: use per-worker copies, skip the repository's `.git` directory, store caches in the OS cache directory, and cap concurrency with a memory gate.
