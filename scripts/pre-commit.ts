// File-scoped pre-commit. Full `bun run vet` stays on CI.
// Staged paths come from file-selector and are passed with --files-from.
// An empty source list must not start a gate: an empty --files-from is a full scan.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { capture, type Capture } from "./capture.ts";

const SOURCE_EXT = /\.(?:tsx?|mts|cts)$/;

export async function runPreCommit(): Promise<number> {
  useLocalBin();
  const selected = await capture(["file-selector", "--staged"]);
  if (selected.exitCode !== 0) return report("file-selector", selected);

  const source = stagedSource(selected.stdout);
  if (source.length === 0) return 0;

  const dir = await mkdtemp(join(tmpdir(), "mutate4ts-files-"));
  const list = join(dir, "files.txt");
  await Bun.write(list, `${source.join("\n")}\n`);

  const gates: { label: string; argv: readonly string[] }[] = [
    {
      label: "fmt",
      argv: ["bun", "fmt", "--no-script", "--check", "--no-error-on-unmatched-pattern", ...source],
    },
    { label: "lint", argv: ["oxlint", "--type-aware", ...source] },
    { label: "stepdown", argv: ["stepdown-rule", "analyze", "--files-from", list] },
    { label: "rule-validator", argv: ["rule-validator", "--files-from", list] },
    { label: "deslop", argv: ["deslop-please-ts"] },
  ];
  const production = productionSources(source);
  if (production.length > 0) {
    const mutationList = join(dir, "production.txt");
    await Bun.write(mutationList, `${production.join("\n")}\n`);
    // Same oracle as scripts/self-gate.ts. The default `bun test` spawns this CLI.
    gates.push({
      label: "mutate4ts",
      argv: [
        "bun",
        "src/index.ts",
        "--test-command",
        "bun test src/cli src/engine src/file-contract src/mutations",
        "--files-from",
        mutationList,
      ],
    });
  }
  for (const gate of gates) {
    const result = await capture(gate.argv);
    if (result.exitCode !== 0) return report(gate.label, result);
  }
  return 0;
}

export function stagedSource(stdout: string): string[] {
  return stdout.split("\n").flatMap((raw) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length === 0 || !SOURCE_EXT.test(line)) return [];
    return [line];
  });
}

function useLocalBin(): void {
  const bin = join(import.meta.dir, "..", "node_modules", ".bin");
  const key = process.env.PATH === undefined && process.env.Path !== undefined ? "Path" : "PATH";
  const current = process.env[key];
  if (current === undefined || current.length === 0) {
    process.env[key] = bin;
    return;
  }
  if (current.split(delimiter).includes(bin)) return;
  process.env[key] = `${bin}${delimiter}${current}`;
}

function productionSources(source: readonly string[]): string[] {
  return source.filter(
    (file) => file.startsWith("src/") && !file.endsWith(".test.ts") && !file.endsWith(".d.ts"),
  );
}

function report(label: string, result: Capture): number {
  process.stderr.write(`pre-commit: ${label} failed (exit ${result.exitCode})\n`);
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
  return result.exitCode === 0 ? 1 : result.exitCode;
}

if (import.meta.main) {
  process.exit(await runPreCommit());
}
