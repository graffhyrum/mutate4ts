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
