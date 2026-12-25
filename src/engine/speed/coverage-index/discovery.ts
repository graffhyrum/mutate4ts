import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { testPositionals } from "../bun-args.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".mutate4ts-cache"]);
const TEST_FILE = /(?:\.test|\.spec|_test|_spec)\.[cm]?[jt]sx?$/;

export async function coverageDirectory(root: string) {
  const bunfig = Bun.file(join(root, "bunfig.toml"));

  if (!(await bunfig.exists())) return "coverage";

  let section = "";

  for (const line of (await bunfig.text()).split("\n")) {
    const setting = stripComment(line).trim();

    if (setting.startsWith("[") && setting.endsWith("]")) {
      section = setting.slice(1, -1).trim();

      continue;
    }

    const dotted = /^test\.coverageDir\s*=\s*(.+)$/.exec(setting);
    const local = /^coverageDir\s*=\s*(.+)$/.exec(setting);

    const raw =
      section === "test"
        ? local?.[1]?.trim()
        : section === ""
          ? (dotted?.[1] ?? local?.[1])?.trim()
          : undefined;

    if (raw === undefined || raw.length === 0) continue;

    const quoted = /^(["'])(.*)\1$/.exec(raw);

    return quoted?.[2] ?? raw;
  }

  return "coverage";
}

function stripComment(line: string) {
  let quote = "";

  for (let index = 0; index < line.length; index++) {
    const char = line[index];

    if (quote !== "") {
      if (char === quote) quote = "";

      continue;
    }

    if (char === '"' || char === "'") quote = char;
    else if (char === "#") return line.slice(0, index);
  }

  return line;
}

export async function discoverTestFiles(projectRoot: string, command: readonly string[]) {
  const positionals = testPositionals(command.slice(2));

  const all = await walkTests(projectRoot);

  if (positionals.length === 0) return all;

  const picked = new Set<string>();

  for (const positional of positionals) {
    for (const file of await expandPositional(projectRoot, all, positional)) picked.add(file);
  }

  return [...picked].sort();
}

async function walkTests(root: string) {
  const names = await readdir(root, { recursive: true });

  const files: string[] = [];

  for (const name of names) {
    const abs = isAbsolute(name) ? name : join(root, name);
    const rel = normalizeRelKey(relative(root, abs));
    const parts = rel.split("/");

    if (parts.some((part) => SKIP_DIRS.has(part))) continue;

    if (parts[0] === "coverage") continue;

    if (!TEST_FILE.test(rel)) continue;

    files.push(rel);
  }

  files.sort();

  return files;
}

async function expandPositional(root: string, all: readonly string[], positional: string) {
  const abs = isAbsolute(positional) ? positional : join(root, positional);

  const info = await stat(abs).catch(() => null);

  if (info?.isFile()) return [normalizeRelKey(relative(root, abs))];

  if (info?.isDirectory()) {
    const prefix = normalizeRelKey(relative(root, abs));

    return all.filter((file) => file === prefix || file.startsWith(`${prefix}/`));
  }

  return all.filter((file) => file.includes(positional));
}

export function normalizeRelKey(filePath: string) {
  const posix = filePath.replaceAll("\\", "/");

  return posix.startsWith("./") ? posix.slice(2) : posix;
}
