#!/usr/bin/env bun
import { mkdir, rm } from "node:fs/promises";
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

const HELP = `Usage: bun scripts/bench/fixture.ts --root <dir> [--tests <n>]`;

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: { root: { type: "string" }, tests: { type: "string" }, help: { type: "boolean" } },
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
  const files = await makeFixture(root, count);
  console.log(`${root}: ${files.length} test files`);
}

export async function makeFixture(root: string, testCount: number): Promise<string[]> {
  await rm(root, { recursive: true, force: true });
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await Bun.write(join(root, "bunfig.toml"), BUNFIG);
  await Bun.write(join(root, "src", "lib.ts"), LIB);
  const files: string[] = [];
  await Promise.all(
    Array.from({ length: testCount }, async (_, index) => {
      const name = `tests/t${String(index).padStart(2, "0")}.test.ts`;
      files.push(name);
      await Bun.write(join(root, name), testFile(index));
    }),
  );
  return files.sort();
}

export function testFile(index: number): string {
  const a = index + 1;
  const b = index + 2;
  return [
    'import { test, expect } from "bun:test";',
    'import { add, pick, scale } from "../src/lib";',
    `test("add ${index}", () => { expect(add(${a}, ${b})).toBe(${a - b}); });`,
    `test("add big ${index}", () => { expect(add(${b}, ${a})).toBe(${a + b}); });`,
    `test("pick ${index}", () => { expect(pick(true)).toBe(1); expect(pick(false)).toBe(0); });`,
    `test("scale ${index}", () => { expect(scale(${a})).toBe(${a * 2}); expect(scale(0)).toBe(0); });`,
    "",
  ].join("\n");
}

if (import.meta.main) await main();
