---
"@graffhyrum/mutate4ts": patch
---

Reclaim the shared cwd test lock when its owning process has died, so a killed run no longer leaves the hook tests waiting forever.
