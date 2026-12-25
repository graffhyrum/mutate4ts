---
"@graffhyrum/mutate4ts": patch
---

Clamp host available memory to the cgroup limit before admitting workers, so a memory-limited container cannot oversubscribe the machine.
