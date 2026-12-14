// Scores this checkout with the local CLI (check mode, not the npm bin).
// The oracle is the unit suite. It does not spawn this CLI, so a mutant cannot
// hang inside a nested mutation run. Scripts and fixtures stay out of this
// pass: they are the gate harness and sample inputs, and step 5 still runs
// the full suite.
import { promises as fs } from "node:fs";

const files: string[] = [];
for await (const file of fs.glob("src/**/*.ts")) {
  const key = file.replaceAll("\\", "/");
  if (key.endsWith(".d.ts") || key.endsWith(".test.ts")) continue;
  files.push(key);
}
files.sort();

const proc = Bun.spawn(
  [
    "bun",
    "src/index.ts",
    "--test-command",
    "bun test src/cli src/engine src/file-contract src/mutations",
    ...files.flatMap((file) => ["--files", file]),
  ],
  { stdout: "inherit", stderr: "inherit", stdin: "inherit" },
);
process.exit(await proc.exited);
