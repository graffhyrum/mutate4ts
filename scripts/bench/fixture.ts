#!/usr/bin/env bun
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const LIB = [
  "export function add(a: number, b: number): number {",
  "  if (a > b) return a + b;",
  "  return a - b;",
  "}",
  "",
  "export function pick(flag: boolean): number {",
  "  return flag ? 1 : 0;",
  "}",
  "",
  "export function scale(n: number): number {",
  "  const factor = n === 0 ? 1 : 2;",
  "  return n * factor;",
  "}",
  "",
].join("\n");

const BUNFIG = ["[test]", "coverageThreshold = 0.95", "coverageSkipTestFiles = true", ""].join(
  "\n",
);

const HELP = `Usage: bun scripts/bench/fixture.ts --root <dir> [--tests <n>] [--sources <n>]`;

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      root: { type: "string" },
      tests: { type: "string" },
      sources: { type: "string" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  if (parsed.values.help === true) {
    console.log(HELP);
    return;
  }
  const root = parsed.values.root;
  if (root === undefined) {
    console.error(HELP);
    process.exit(2);
  }
  const count = parsed.values.tests === undefined ? 12 : Number(parsed.values.tests);
  if (!Number.isInteger(count) || count < 1) {
    console.error("--tests must be a positive integer");
    process.exit(2);
  }
  const sources = parsed.values.sources === undefined ? 1 : Number(parsed.values.sources);
  if (!Number.isInteger(sources) || sources < 1) {
    console.error("--sources must be a positive integer");
    process.exit(2);
  }
  const files = await makeFixture(root, count, sources);
  console.log(`${root}: ${files.length} test files, ${sources} source files`);
}

export const OWNER_FILE = ".mutate4ts-fixture";

export async function makeFixture(
  root: string,
  testCount: number,
  sourceCount = 1,
): Promise<string[]> {
  await assertOwned(root);
  await rm(root, { recursive: true, force: true });
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await Bun.write(join(root, OWNER_FILE), "mutate4ts benchmark fixture\n");
  await Bun.write(join(root, "bunfig.toml"), BUNFIG);
  await Promise.all(sourceKeys(sourceCount).map((key) => Bun.write(join(root, key), LIB)));
  const files: string[] = [];
  await Promise.all(
    Array.from({ length: testCount }, async (_, index) => {
      const name = `tests/t${String(index).padStart(2, "0")}.test.ts`;
      files.push(name);
      await Bun.write(join(root, name), testFile(index, sourceCount));
    }),
  );
  return files.sort();
}

async function assertOwned(root: string): Promise<void> {
  const entries: string[] = await readdir(root).catch(() => []);
  if (entries.length === 0 || entries.includes(OWNER_FILE)) return;
  throw new Error(`refusing to replace ${root}: not a mutate4ts benchmark fixture`);
}

export function sourceKeys(sourceCount: number): string[] {
  return Array.from({ length: sourceCount }, (_, index) => `src/${sourceName(index)}`);
}

export function testFile(index: number, sourceCount = 1): string {
  const a = index + 1;
  const b = index + 2;
  const source = sourceName(index % sourceCount).replace(/\.ts$/, "");
  return [
    'import { test, expect } from "bun:test";',
    `import { add, pick, scale } from "../src/${source}";`,
    `test("add ${index}", () => { expect(add(${a}, ${b})).toBe(${a - b}); });`,
    `test("add big ${index}", () => { expect(add(${b}, ${a})).toBe(${a + b}); });`,
    `test("pick ${index}", () => { expect(pick(true)).toBe(1); expect(pick(false)).toBe(0); });`,
    `test("scale ${index}", () => { expect(scale(${a})).toBe(${a * 2}); expect(scale(0)).toBe(0); });`,
    "",
  ].join("\n");
}

export function sourceName(index: number): string {
  return index === 0 ? "lib.ts" : `lib${index}.ts`;
}

if (import.meta.main) await main();
