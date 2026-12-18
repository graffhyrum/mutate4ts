import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import { type } from "arktype";
import { cacheDirectory, hashContent } from "../cache.ts";
import { CoverageIndex, CoverageSnapshot } from "./index.ts";

const VERSION = 1;
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const INPUT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".toml",
  ".yaml",
  ".yml",
  ".txt",
  ".csv",
  ".xml",
]);

const coverageDocument = type({
  version: "1",
  key: "string",
  lines: { "[string]": { "[string]": "string[]" } },
  durations: { "[string]": "number" },
});

const parseCoverageDocument = type("string.json.parse").to(coverageDocument);

export async function loadCoverageCache(
  projectRoot: string,
  command: readonly string[],
  key?: string,
): Promise<CoverageIndex | null> {
  const wanted = key ?? (await coverageKey(projectRoot, command));
  const dir = cacheDirectory(projectRoot);
  const shards = await readdir(join(dir, "coverage")).catch(() => []);
  const paths = shards
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, "coverage", name));
  for (const path of paths) {
    const file = Bun.file(path);
    if (!(await file.exists())) continue;
    const parsed = parseCoverageDocument(await file.text());
    if (parsed instanceof type.errors || parsed.key !== wanted) continue;
    return CoverageIndex.fromSnapshot(
      projectRoot,
      new CoverageSnapshot(parsed.lines, parsed.durations),
    );
  }
  return null;
}

export async function saveCoverageCache(
  projectRoot: string,
  command: readonly string[],
  index: CoverageIndex,
  key?: string,
): Promise<void> {
  const storedKey = key ?? (await coverageKey(projectRoot, command));
  const dir = join(cacheDirectory(projectRoot), "coverage");
  const path = join(dir, `${process.pid}.json`);
  const snapshot = index.snapshot();
  const body = JSON.stringify({
    version: VERSION,
    key: storedKey,
    lines: snapshot.lines(),
    durations: snapshot.durations(),
  });
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await Bun.write(tmp, body);
  await rename(tmp, path);
}

export async function coverageKey(
  projectRoot: string,
  command: readonly string[],
): Promise<string> {
  const entries = await readdir(projectRoot, { recursive: true });
  const parts = await Promise.all(
    entries.map(async (rel) => {
      const segments = rel.split(sep);
      const name = basename(rel);
      if (
        segments.some((part, index) => {
          if (SKIP_DIRS.has(part)) return true;
          if (!part.startsWith(".")) return false;
          return index !== segments.length - 1 || !isEnvFile(name);
        })
      )
        return null;
      if (segments[0] === "coverage") return null;
      if (!isEnvFile(name) && !INPUT_EXTENSIONS.has(extname(name))) return null;
      const abs = join(projectRoot, rel);
      if (!(await isRegularFile(abs))) return null;
      const bytes = new Uint8Array(await Bun.file(abs).arrayBuffer());
      return `${rel}\0${hashBytes(bytes)}`;
    }),
  );
  const files = parts.filter((part): part is string => part !== null).sort();
  return hashContent(`${VERSION}\0${command.join("\0")}\0${files.join("\n")}`);
}

function isEnvFile(name: string): boolean {
  return name === ".env" || name.startsWith(".env.");
}

function hashBytes(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}
