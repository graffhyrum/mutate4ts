import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { capture } from "./capture.ts";

const SKIP_DIRS = new Set([".git", ".quality", "build", "dist", "node_modules"]);
const SOURCE_FILE = /\.(ts|tsx|js|jsx)$/;

async function sourcePaths(): Promise<string[]> {
  const entries = await readdir(process.cwd(), { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map((entry) => {
      const parent =
        entry.parentPath === "."
          ? ""
          : relative(process.cwd(), entry.parentPath).replaceAll("\\", "/");
      return parent === "" ? entry.name : `${parent}/${entry.name}`;
    })
    .filter((path) => !path.split("/").some((part) => SKIP_DIRS.has(part)))
    .sort();
}

const listPath = join(tmpdir(), `mutate4ts-rule-validator-${process.pid}.txt`);
const paths = await sourcePaths();
await Bun.write(listPath, `${paths.map((path) => `${path}\n`).join("")}`);

let exitCode = 1;
try {
  const result = await capture(["rule-validator", "--files-from", listPath]);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  exitCode = result.exitCode;
} finally {
  await rm(listPath, { force: true });
}
process.exit(exitCode);
