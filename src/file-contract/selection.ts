import { discoverFullScanKeys } from "./paths/discovery.ts";
import { hasExplicitListExtension } from "./paths/extensions.ts";
import { comparePath, normalizeBaselineKey } from "./paths/path-key.ts";
import { pathExists, readPathLines } from "./paths/read-inputs.ts";

export type SelectionMode = "full" | "scoped";

type TargetingInputs = {
  filesFlags: readonly string[];
  filesFromPresent: boolean;
  filesFromEmpty: boolean;
  legacySourcePresent: boolean;
};

export class FileTargets {
  readonly #mode: SelectionMode;
  readonly #targetKeys: readonly string[];

  constructor(mode: SelectionMode, targetKeys: readonly string[]) {
    this.#mode = mode;
    this.#targetKeys = targetKeys;
  }

  get mode() {
    return this.#mode;
  }

  get targetKeys() {
    return this.#targetKeys;
  }
}

export async function selectTargetFiles(input: {
  readonly filesFlags: readonly string[];
  readonly filesFrom: string | undefined;
  readonly legacySourceFile: string | undefined;
}) {
  const literal: string[] = [...input.filesFlags];

  if (input.legacySourceFile) {
    literal.push(normalizeBaselineKey(input.legacySourceFile));
  }

  const fromLines =
    input.filesFrom === undefined
      ? undefined
      : await readPathLines(input.filesFrom, "--files-from");

  if (fromLines !== undefined) literal.push(...fromLines);

  const mode = resolveSelectionMode({
    filesFlags: input.filesFlags,
    filesFromPresent: input.filesFrom !== undefined,
    filesFromEmpty: fromLines !== undefined && fromLines.length === 0,
    legacySourcePresent: input.legacySourceFile !== undefined,
  });

  if (mode === "full") {
    return new FileTargets(mode, await discoverFullScanKeys());
  }

  return new FileTargets("scoped", await buildScopedKeys(literal));
}

function resolveSelectionMode(inputs: TargetingInputs) {
  const hasFiles = inputs.filesFlags.length > 0;
  const hasLegacy = inputs.legacySourcePresent;
  const hasFilesFrom = inputs.filesFromPresent;

  if (!hasFiles && !hasFilesFrom && !hasLegacy) {
    return "full";
  }

  if (hasFilesFrom && !hasFiles && !hasLegacy && inputs.filesFromEmpty) {
    return "full";
  }

  return "scoped";
}

async function buildScopedKeys(literalPaths: string[]) {
  const raw = [...new Set(literalPaths)].sort(comparePath);
  const out: string[] = [];

  for (const key of raw) {
    if (!hasExplicitListExtension(key)) continue;

    if (!(await pathExists(key))) continue;

    out.push(key);
  }

  return out;
}
