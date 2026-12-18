import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { MutationSite } from "../../mutations/registry.ts";
import { applyMutation } from "../ast/apply.ts";
import { FileError, RestoreError } from "../io/file-ops.ts";
import type { Plan } from "../run/execute.ts";
import { computeTimeoutMs } from "../run/timeout.ts";
import { selectedTestCommand } from "./bun-args.ts";
import { hashContent, mutantKey } from "./cache.ts";
import type { CoverageIndex } from "./coverage-index/index.ts";

export type PlanInput = {
  readonly root: string;
  readonly filePath: string;
  readonly originalSource: string;
  readonly testCommand: readonly string[];
  readonly timeoutMs: number;
  readonly timeoutFactor: number;
  readonly coverage: CoverageIndex | undefined;
  readonly site: MutationSite;
  readonly sourceHash: string;
  readonly testHashes: Map<string, string>;
};

export async function buildPlan(input: PlanInput): Promise<Plan> {
  const lines = linesTouched(input.originalSource, input.site.span.start, input.site.span.end);
  const tests = input.coverage?.coveringTests(input.filePath, lines) ?? null;
  const uncovered = tests !== null && tests.length === 0;
  const command =
    tests === null || tests.length === 0
      ? input.testCommand
      : selectedTestCommand(input.testCommand, tests);
  const timeoutMs =
    tests === null || tests.length === 0
      ? input.timeoutMs
      : computeTimeoutMs(input.coverage?.durationMs(tests) ?? 0, input.timeoutFactor);
  const testsHash =
    tests === null
      ? hashContent(input.testCommand.join("\0"))
      : await hashTests(input.root, tests, input.testHashes);
  return {
    command,
    timeoutMs,
    uncovered,
    key: mutantKey({
      filePath: input.filePath,
      start: input.site.span.start,
      end: input.site.span.end,
      originalText: input.site.originalText,
      mutatedText: input.site.mutatedText,
      sourceHash: input.sourceHash,
      testsHash,
      testCommand: input.testCommand.join("\0"),
      timeoutFactor: input.timeoutFactor,
    }),
  };
}

export function linesTouched(source: string, start: number, end: number): number[] {
  const last = end > start ? end - 1 : start;
  const startLine = source.slice(0, start).split("\n").length;
  const endLine = source.slice(0, last).split("\n").length;
  const lines: number[] = [];
  for (let line = startLine; line <= endLine; line++) lines.push(line);
  return lines;
}

export async function hashTests(
  root: string,
  files: readonly string[],
  memo: Map<string, string>,
): Promise<string> {
  const parts: string[] = [];
  for (const file of [...files].sort()) {
    let hashed = memo.get(file);
    if (hashed === undefined) {
      const abs = join(root, file);
      const body = (await Bun.file(abs).exists()) ? await Bun.file(abs).text() : "";
      hashed = hashContent(body);
      memo.set(file, hashed);
    }
    parts.push(`${file}\n${hashed}`);
  }
  return hashContent(parts.join("\n"));
}

export async function writeMutant(
  sourcePath: string,
  dest: string,
  content: string,
): Promise<void> {
  const info = await stat(sourcePath).catch((cause: unknown) => {
    throw new FileError({ path: sourcePath, cause });
  });
  if (!info.isFile()) throw new FileError({ path: sourcePath, cause: new Error("not a file") });
  await mkdir(dirname(dest), { recursive: true });
  try {
    await Bun.write(dest, content);
  } catch (cause) {
    throw new FileError({ path: sourcePath, cause });
  }
}

export async function restoreFile(
  dest: string,
  original: string,
  reportedPath: string,
): Promise<void> {
  try {
    await Bun.write(dest, original);
  } catch (cause) {
    throw new RestoreError({ path: reportedPath, cause });
  }
}
