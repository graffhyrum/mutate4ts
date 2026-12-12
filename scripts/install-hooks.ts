// Points this checkout at .githooks/. Skips a non-worktree install so
// `bun install` outside a git checkout does not fail.
import { capture } from "./capture.ts";

// Missing git is exit 127 from capture, not a thrown ENOENT. That skips setup.
// A real `git config` failure below still exits non-zero.
const inside = await capture(["git", "rev-parse", "--is-inside-work-tree"]);
if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") {
  process.exit(0);
}
const set = await capture(["git", "config", "core.hooksPath", ".githooks"]);
if (set.exitCode !== 0) {
  if (set.stderr.length > 0) process.stderr.write(set.stderr);
  process.exit(set.exitCode);
}
