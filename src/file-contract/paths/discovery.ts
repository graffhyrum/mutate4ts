import { promises as fs } from "node:fs";
import { hasExplicitListExtension, isExcludedFromDiscovery } from "./extensions.ts";
import { comparePath } from "./path-key.ts";
import { pathExists } from "./read-inputs.ts";

const DISCOVERY_GLOB = "**/*.{ts,tsx,mts,cts}";

export async function discoverFullScanKeys() {
  const keys: string[] = [];

  for await (const file of fs.glob(DISCOVERY_GLOB)) {
    const key = file.replaceAll("\\", "/");

    if (isExcludedFromDiscovery(key)) continue;

    if (!hasExplicitListExtension(key)) continue;

    if (!(await pathExists(key))) continue;

    keys.push(key);
  }

  return keys.sort(comparePath);
}
