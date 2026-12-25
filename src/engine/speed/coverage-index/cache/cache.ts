import { lstat, mkdir, readdir, rename } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type } from "arktype";
import { cacheDirectory } from "../../cache/cache.ts";
import { hashContent } from "../../cache/hash.ts";
import { coverageDirectory } from "../discovery.ts";
import { CoverageIndex, CoverageSnapshot } from "../index/index.ts";

const VERSION = 2;

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".git",
  ".quality",
  ".cache",
  ".mutate4ts-cache",
]);

const IGNORE_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
]);

const GENERATED_FILES = new Set([".vet-metrics.jsonl", ".DS_Store"]);

const coverageDocument = type({
  version: "2",
  key: "string",
  lines: { "[string]": { "[string]": "string[]" } },
  durations: { "[string]": "number" },
});

const parseCoverageDocument = type("string.json.parse").to(coverageDocument);

export async function loadCoverageCache(
  projectRoot: string,
  command: readonly string[],
  key?: string,
) {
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
) {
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

export async function coverageKey(projectRoot: string, command: readonly string[]) {
  const entries = await readdir(projectRoot, { recursive: true });

  const outputDir = await coverageDirectory(projectRoot);

  const absoluteOutputDir = isAbsolute(outputDir) ? outputDir : resolve(projectRoot, outputDir);
  const relativeOutputFile = relative(projectRoot, join(absoluteOutputDir, "lcov.info"));
  const generatedReports = new Set(["coverage/lcov.info"]);

  if (
    relativeOutputFile !== "" &&
    relativeOutputFile !== ".." &&
    !relativeOutputFile.startsWith(`..${sep}`)
  ) {
    generatedReports.add(relativeOutputFile);
  }

  const files: string[] = [];

  for (const rel of entries) {
    const segments = rel.split(sep);
    const name = basename(rel);

    if (segments.some((part) => SKIP_DIRS.has(part))) continue;

    if (generatedReports.has(rel)) continue;

    const isEnvFile = name === ".env" || name.startsWith(".env.");

    if (!isEnvFile && (IGNORE_EXTENSIONS.has(extname(name)) || GENERATED_FILES.has(name))) {
      continue;
    }

    const abs = join(projectRoot, rel);

    if (!(await isRegularFile(abs))) continue;

    files.push(`${rel}\0${await hashFile(abs)}`);
  }

  files.sort();

  return hashContent(`${VERSION}\0${command.join("\0")}\0${files.join("\n")}`);
}

async function isRegularFile(path: string) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function hashFile(path: string) {
  const hasher = new Bun.CryptoHasher("sha256");

  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);

  return hasher.digest("hex");
}
