import { describe, expect, test } from "bun:test";
import { parseLcov } from "./lcov.ts";

describe("parseLcov", () => {
  const roots = ["/project", "/real/project"];

  test("source paths under a root keep only executed lines", () => {
    const text = [
      "SF:/project/src/t.ts",
      "DA:2,1",
      "DA:3,0",
      "DA:4,3",
      "end_of_record",
      "SF:/real/project/src/u.ts",
      "DA:5,2",
      "end_of_record",
      "",
    ].join("\n");

    const hits = parseLcov(text, roots);

    expect([...hits.keys()].sort()).toEqual(["src/t.ts", "src/u.ts"]);
    expect([...(hits.get("src/t.ts") ?? [])].sort((a, b) => a - b)).toEqual([2, 4]);
    expect([...(hits.get("src/u.ts") ?? [])]).toEqual([5]);
  });

  test("out-of-root records, path escapes and malformed entries are ignored", () => {
    const text = [
      "SF:/elsewhere/secret.ts",
      "DA:1,1",
      "end_of_record",
      "SF:src/../escape.ts",
      "DA:1,1",
      "end_of_record",
      "SF:src\\win.ts",
      "DA:7,1",
      "DA:not-a-line,1",
      "DA:8",
      "end_of_record",
      "DA:9,1",
      "",
    ].join("\n");

    const hits = parseLcov(text, roots);

    expect([...hits.keys()]).toEqual(["src/win.ts"]);
    expect([...(hits.get("src/win.ts") ?? [])]).toEqual([7]);
  });

  test("dot-prefixed relative paths are normalized", () => {
    const hits = parseLcov(
      ["SF:./src/a.ts", "DA:1,1", "end_of_record", "SF:src/b.ts", "DA:2,1", ""].join("\n"),
      roots,
    );

    expect([...hits.keys()].sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });
});
