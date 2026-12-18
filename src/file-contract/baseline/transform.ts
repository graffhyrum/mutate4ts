import { comparePath, UsageError } from "../paths/path-key.ts";
import { pathExists } from "../paths/read-inputs.ts";
import {
  BASELINE_VERSION,
  baselineFiles,
  renameFrom,
  renameTo,
  type BaselineDocument,
  type RenamePair,
} from "../report/types.ts";

export function allowedCount(baseline: BaselineDocument | null, key: string) {
  if (!baseline) return 0;

  return baselineFiles(baseline)[key] ?? 0;
}

export async function applyRenamesInMemory(baseline: BaselineDocument, pairs: RenamePair[]) {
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

function validateRenameGraph(pairs: RenamePair[]) {
  const toCounts = new Map<string, number>();

  for (const pair of pairs) {
    toCounts.set(renameTo(pair), (toCounts.get(renameTo(pair)) ?? 0) + 1);

    if ((toCounts.get(renameTo(pair)) ?? 0) > 1) {
      throw new UsageError("rename map: duplicate to path");
    }
  }
}

async function applyRenamePair(files: Record<string, number>, pair: RenamePair) {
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

export function serializeBaseline(doc: BaselineDocument) {
  const stored = baselineFiles(doc);
  const sortedKeys = Object.keys(stored).sort(comparePath);
  const files: Record<string, number> = {};

  for (const key of sortedKeys) {
    const count = stored[key];

    if (count !== undefined && count > 0) files[key] = count;
  }

  return `${JSON.stringify({ version: BASELINE_VERSION, files }, null, 2)}\n`;
}

export function buildSeedBaseline(violationsByFile: Map<string, number>) {
  const files: Record<string, number> = {};

  for (const [key, count] of violationsByFile) {
    if (count > 0) files[key] = count;
  }

  return { version: BASELINE_VERSION, files };
}

export function pruneMissingKeys(baseline: BaselineDocument, existingKeys: Set<string>) {
  const files: Record<string, number> = {};

  for (const [key, count] of Object.entries(baselineFiles(baseline))) {
    if (existingKeys.has(key)) files[key] = count;
  }

  return { version: BASELINE_VERSION, files };
}
