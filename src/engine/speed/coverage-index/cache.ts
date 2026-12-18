import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { extname, join, sep } from "node:path";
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
): Promise<CoverageIndex | null> {
  const dir = cacheDirectory(projectRoot);
  const key = await coverageKey(projectRoot, command);
  const shards = await readdir(join(dir, "coverage")).catch(() => []);
  const paths = shards
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, "coverage", name));
  for (const path of paths) {
    const file = Bun.file(path);
    if (!(await file.exists())) continue;
    const parsed = parseCoverageDocument(await file.text());
    if (parsed instanceof type.errors || parsed.key !== key) continue;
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
): Promise<void> {
  const dir = join(cacheDirectory(projectRoot), "coverage");
  const path = join(dir, `${process.pid}.json`);
  const snapshot = index.snapshot();
  const body = JSON.stringify({
    version: VERSION,
    key: await coverageKey(projectRoot, command),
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
      if (segments.some((part) => SKIP_DIRS.has(part) || part.startsWith("."))) return null;
      if (segments[0] === "coverage") return null;
      if (!INPUT_EXTENSIONS.has(extname(rel))) return null;
      const abs = join(projectRoot, rel);
      if (!(await isRegularFile(abs))) return null;
      const bytes = new Uint8Array(await Bun.file(abs).arrayBuffer());
      return `${rel}\0${hashBytes(bytes)}`;
    }),
  );
  const files = parts.filter((part): part is string => part !== null).sort();
  return hashContent(`${VERSION}\0${command.join("\0")}\0${files.join("\n")}`);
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
