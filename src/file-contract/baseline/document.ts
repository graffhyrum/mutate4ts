import { promises as fs } from "node:fs";
import path from "node:path";
import { comparePath, normalizeBaselineKey, UsageError } from "../paths/path-key.ts";
import { pathExists } from "../paths/read-inputs.ts";
import {
  BASELINE_VERSION,
  baselineFiles,
  renameFrom,
  renameTo,
  type BaselineDocument,
  type RenamePair,
} from "../report/types.ts";

export const DEFAULT_BASELINE_PATH = ".quality/mutate4ts-baseline.json";

export async function readBaselineFile(baselinePath: string): Promise<BaselineDocument | null> {
  try {
    await fs.access(baselinePath);
  } catch {
    return null;
  }
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await Bun.file(baselinePath).arrayBuffer(),
  );
  if (raw.startsWith("\uFEFF")) {
    throw new UsageError("baseline file: UTF-8 BOM is not allowed");
  }
  let parsed: unknown;
  try {
    // Per-key UsageError messages are a tested contract; arktype would replace them.
    // oxlint-disable-next-line no-restricted-properties
    parsed = JSON.parse(raw);
  } catch {
    throw new UsageError("baseline file: invalid JSON");
  }
  return validateBaselineDocument(parsed);
}

function validateBaselineDocument(value: unknown): BaselineDocument {
  if (!value || typeof value !== "object") {
    throw new UsageError("baseline file: invalid shape");
  }
  const doc = value as Record<string, unknown>;
  if (doc.version !== BASELINE_VERSION) {
    throw new UsageError("baseline file: unsupported version");
  }
  if (!doc.files || typeof doc.files !== "object" || Array.isArray(doc.files)) {
    throw new UsageError("baseline file: invalid files map");
  }
  const files: Record<string, number> = {};
  for (const [key, count] of Object.entries(doc.files as Record<string, unknown>)) {
    try {
      normalizeBaselineKey(key);
    } catch {
      throw new UsageError(`baseline file: invalid key ${key}`);
    }
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw new UsageError(`baseline file: invalid count for ${key}`);
    }
    if (count > 0) files[key] = count;
  }
  return { version: BASELINE_VERSION, files };
}

export function allowedCount(baseline: BaselineDocument | null, key: string): number {
  if (!baseline) return 0;
  return baselineFiles(baseline)[key] ?? 0;
}

export async function applyRenamesInMemory(
  baseline: BaselineDocument,
  pairs: RenamePair[],
): Promise<BaselineDocument> {
  const sorted = [...pairs].sort((a, b) => comparePath(renameTo(a), renameTo(b)));
  validateRenameGraph(sorted);
  const files = { ...baselineFiles(baseline) };
  let remaining = [...sorted];
  while (remaining.length > 0) {
    const fromSet = new Set(remaining.map((p) => renameFrom(p)));
    const ready = remaining.filter((p) => !fromSet.has(renameTo(p)));
    if (ready.length === 0) {
      throw new UsageError("rename map contains a cycle");
    }
    for (const pair of ready) {
      await applyRenamePair(files, pair);
      remaining = remaining.filter((p) => p !== pair);
    }
  }
  return { version: BASELINE_VERSION, files };
}

function validateRenameGraph(pairs: RenamePair[]): void {
  const toCounts = new Map<string, number>();
  for (const pair of pairs) {
    toCounts.set(renameTo(pair), (toCounts.get(renameTo(pair)) ?? 0) + 1);
    if ((toCounts.get(renameTo(pair)) ?? 0) > 1) {
      throw new UsageError("rename map: duplicate to path");
    }
  }
}

async function applyRenamePair(files: Record<string, number>, pair: RenamePair): Promise<void> {
  const to = renameTo(pair);
  const from = renameFrom(pair);
  const toExists = await pathExists(to);
  if (!toExists) {
    throw new UsageError(`rename map: to path does not exist: ${to}`);
  }
  if (!(from in files)) {
    return;
  }
  if (to in files) {
    throw new UsageError(`rename map: to path already has a baseline key: ${to}`);
  }
  const fromCount = files[from];
  if (fromCount === undefined) return;
  files[to] = fromCount;
  delete files[from];
}

export async function writeBaselineIfChanged(
  baselinePath: string,
  doc: BaselineDocument,
): Promise<void> {
  const next = serializeBaseline(doc);
  let previous = "";
  try {
    previous = await Bun.file(baselinePath).text();
  } catch {
    previous = "";
  }
  if (previous === next) return;
  await fs.mkdir(path.dirname(baselinePath), { recursive: true });
  await Bun.write(baselinePath, next);
}

export function serializeBaseline(doc: BaselineDocument): string {
  const stored = baselineFiles(doc);
  const sortedKeys = Object.keys(stored).sort(comparePath);
  const files: Record<string, number> = {};
  for (const key of sortedKeys) {
    const count = stored[key];
    if (count !== undefined && count > 0) files[key] = count;
  }
  return `${JSON.stringify({ version: BASELINE_VERSION, files }, null, 2)}\n`;
}

export function buildSeedBaseline(violationsByFile: Map<string, number>): BaselineDocument {
  const files: Record<string, number> = {};
  for (const [key, count] of violationsByFile) {
    if (count > 0) files[key] = count;
  }
  return { version: BASELINE_VERSION, files };
}

export function pruneMissingKeys(
  baseline: BaselineDocument,
  existingKeys: Set<string>,
): BaselineDocument {
  const files: Record<string, number> = {};
  for (const [key, count] of Object.entries(baselineFiles(baseline))) {
    if (existingKeys.has(key)) files[key] = count;
  }
  return { version: BASELINE_VERSION, files };
}

export async function assertBaselineAbsent(baselinePath: string): Promise<void> {
  if (await pathExists(baselinePath)) {
    throw new UsageError("baseline file already exists");
  }
}

export function assertBaselinePresent(
  baseline: BaselineDocument | null,
): asserts baseline is BaselineDocument {
  if (!baseline) {
    throw new UsageError("baseline file missing; run a full scan with --seed first");
  }
}
