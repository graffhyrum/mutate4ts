import { discoverFullScanKeys } from "../file-contract/paths/discovery.ts";
import { normalizeBaselineKey } from "../file-contract/paths/path-key.ts";
import { readPathLines } from "../file-contract/paths/read-inputs.ts";
import {
  buildScopedKeys,
  resolveSelectionMode,
  type SelectionMode,
  type TargetingInputs,
} from "../file-contract/selection.ts";
import type { ParsedCli } from "./options.ts";

export class FileTargets {
  readonly #mode: SelectionMode;
  readonly #legacySourcePresent: boolean;
  readonly #targetKeys: readonly string[];

  constructor(mode: SelectionMode, legacySourcePresent: boolean, targetKeys: readonly string[]) {
    this.#mode = mode;
    this.#legacySourcePresent = legacySourcePresent;
    this.#targetKeys = targetKeys;
  }

  get mode(): SelectionMode {
    return this.#mode;
  }

  get legacySourcePresent(): boolean {
    return this.#legacySourcePresent;
  }

  get targetKeys(): readonly string[] {
    return this.#targetKeys;
  }
}

export async function resolveFileSelection(opts: ParsedCli): Promise<FileTargets> {
  const literal: string[] = [...opts.filesFlags];
  if (opts.legacySourceFile) {
    literal.push(normalizeBaselineKey(opts.legacySourceFile));
  }
  const fromLines =
    opts.filesFrom === undefined ? undefined : await readPathLines(opts.filesFrom, "--files-from");
  if (fromLines !== undefined) literal.push(...fromLines);
  const filesFromEmpty = fromLines !== undefined && fromLines.length === 0;
  const inputs: TargetingInputs = {
    filesFlags: opts.filesFlags,
    filesFromPresent: opts.filesFrom !== undefined,
    filesFromEmpty,
    legacySourcePresent: opts.legacySourceFile !== undefined,
  };
  const mode = resolveSelectionMode(inputs);
  if (mode === "full") {
    const keys = await discoverFullScanKeys();
    return new FileTargets(mode, false, keys);
  }
  const scopedKeys = await buildScopedKeys(literal);
  return new FileTargets("scoped", opts.legacySourceFile !== undefined, scopedKeys);
}
