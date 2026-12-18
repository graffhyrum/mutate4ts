import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertBaselineAbsent, assertBaselinePresent } from "./document.ts";
import { allowedCount, pruneMissingKeys } from "./transform.ts";
import { baselineFiles } from "../report/types.ts";

describe("baseline assert helpers", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "m4t-base-assert-"));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("pruneMissingKeys and assert helpers", async () => {
    const doc = { version: 1 as const, files: { "a.ts": 1, "b.ts": 2 } };

    expect(baselineFiles(pruneMissingKeys(doc, new Set(["a.ts"])))).toEqual({ "a.ts": 1 });

    const missing = join(dir, "nope-baseline.json");

    await assertBaselineAbsent(missing);

    const present = join(dir, "present-baseline.json");

    writeFileSync(present, "{}");

    await Promise.resolve(expect(assertBaselineAbsent(present)).rejects.toThrow("already exists"));

    expect(() => assertBaselinePresent(null)).toThrow("missing");

    assertBaselinePresent(doc);

    expect(allowedCount(doc, "a.ts")).toBe(1);
    expect(allowedCount(null, "a.ts")).toBe(0);
  });
});
