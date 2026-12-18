import { mkdir, readdir, rename, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { type } from "arktype";

const CACHE_VERSION = 1;

const storedOutcome = type({ status: "'killed'", exitCode: "number" })
  .or({ status: "'survived'", "reason?": "'no-coverage'" })
  .or({ status: "'timeout'", timeoutMs: "number" })
  .or({ status: "'error'", message: "string" });

const cacheDocument = type({
  version: "1",
  entries: { "[string]": storedOutcome },
});

const parseCacheDocument = type("string.json.parse").to(cacheDocument);

export type CacheMode = "off" | "use" | "refresh";

export type StoredOutcome = typeof storedOutcome.infer;

export class ResultCache {
  readonly #path: string | null;
  readonly #entries: Map<string, StoredOutcome>;
  #dirty = false;
  #version = 0;

  constructor(path: string | null, entries: Map<string, StoredOutcome>) {
    this.#path = path;
    this.#entries = entries;
  }

  lookup(key: string): StoredOutcome | null {
    return this.#entries.get(key) ?? null;
  }

  remember(key: string, outcome: StoredOutcome): void {
    if (this.#path === null) return;
    if (outcome.status === "error" || outcome.status === "timeout") return;
    this.#entries.set(key, outcome);
    this.#dirty = true;
    this.#version += 1;
  }

  async flush(): Promise<void> {
    if (this.#path === null || !this.#dirty) return;
    const version = this.#version;
    const path = this.#path;
    const body = JSON.stringify({
      version: CACHE_VERSION,
      entries: Object.fromEntries(this.#entries),
    });
    await enqueueFlush(async () => {
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      await Bun.write(tmp, body);
      await rename(tmp, path);
    });
    if (this.#version === version) this.#dirty = false;
  }
}

let flushChain: Promise<void> = Promise.resolve();

function enqueueFlush(write: () => Promise<void>): Promise<void> {
  const run = flushChain.then(write);
  flushChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function loadResultCache(projectRoot: string, mode: CacheMode): Promise<ResultCache> {
  if (mode === "off") return new ResultCache(null, new Map());
  const dir = cacheDirectory(projectRoot);
  const shard = join(dir, "results", `${process.pid}.json`);
  const entries = mode === "use" ? await readAllEntries(dir) : new Map<string, StoredOutcome>();
  return new ResultCache(shard, entries);
}

async function readAllEntries(dir: string): Promise<Map<string, StoredOutcome>> {
  const merged = new Map<string, StoredOutcome>();
  const results = join(dir, "results");
  const shards = (await readdir(results).catch(() => [])).filter((file) => file.endsWith(".json"));
  const ordered = await Promise.all(
    shards.map(async (name) => ({
      name,
      modified: (await stat(join(results, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  ordered.sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name));
  for (const shard of ordered) {
    for (const [key, value] of await readEntries(join(results, shard.name))) merged.set(key, value);
  }
  return merged;
}

export function cacheDirectory(projectRoot: string): string {
  const root = resolve(projectRoot);
  const leaf = join("mutate4ts", hashContent(root));
  const base = process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  for (const candidate of [
    join(base, leaf),
    join(homedir(), ".cache", leaf),
    join(tmpdir(), leaf),
  ]) {
    const absolute = resolve(candidate);
    if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) return candidate;
  }
  throw new Error("cannot place the cache outside the project root");
}

export function mutantKey(input: {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
  readonly originalText: string;
  readonly mutatedText: string;
  readonly sourceHash: string;
  readonly testsHash: string;
  readonly testCommand: string;
  readonly timeoutFactor: number;
}): string {
  return hashContent(
    JSON.stringify({
      version: CACHE_VERSION,
      filePath: input.filePath,
      start: input.start,
      end: input.end,
      originalText: input.originalText,
      mutatedText: input.mutatedText,
      sourceHash: input.sourceHash,
      testsHash: input.testsHash,
      testCommand: input.testCommand,
      timeoutFactor: input.timeoutFactor,
    }),
  );
}

export function hashContent(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

async function readEntries(path: string): Promise<Map<string, StoredOutcome>> {
  const file = Bun.file(path);
  if (!(await file.exists())) return new Map();
  const parsed = parseCacheDocument(await file.text());
  if (parsed instanceof type.errors) return new Map();
  return new Map(Object.entries(parsed.entries));
}
