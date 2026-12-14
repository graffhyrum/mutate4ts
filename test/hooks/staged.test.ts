import { expect, test } from "bun:test";
import { partialMessage, partialPaths, readSelection } from "../../scripts/gate/staged.ts";

const document = {
  schema: "ts-quality/file-selector/v1",
  files: ["src/a.ts"],
  renames: [{ from: "src/old.ts", to: "src/a.ts" }],
  deletes: ["src/gone.ts"],
};

test("readSelection reads a file-selector document", () => {
  expect(readSelection(`${JSON.stringify(document)}\n`)).toEqual([
    ["src/a.ts"],
    ["src/old.ts\tsrc/a.ts"],
  ]);
});

test("readSelection rejects text that is not the document", () => {
  const parsed = readSelection("not-json");
  if (!isErrorText(parsed)) throw new Error("expected an error string");
  expect(parsed.startsWith("file-selector:")).toBe(true);
});

test("partialPaths keeps a path that is staged and dirty", () => {
  const porcelain = [
    "MM src/a.ts",
    "M  src/clean.ts",
    " M src/unstaged.ts",
    "?? src/new.ts",
    "A  src/added.ts",
    "RM src/old.ts -> src/renamed.ts",
    "R  src/from.ts -> src/to.ts",
    'MM "src/quote.ts"',
    "MM src/crlf.ts\r",
    "MM",
    "",
  ].join("\n");
  expect(partialPaths(porcelain)).toEqual([
    "src/a.ts",
    "src/renamed.ts",
    "src/quote.ts",
    "src/crlf.ts",
  ]);
});

test("partialPaths unquotes escaped characters", () => {
  expect(partialPaths(String.raw`MM "src/a\"b.ts"`)).toEqual(['src/a"b.ts']);
  expect(partialPaths(String.raw`MM "src\\a.ts"`)).toEqual(["src\\a.ts"]);
});

test("partialMessage names every blocked path", () => {
  expect(partialMessage(["src/a.ts", "src/b.ts"])).toBe(
    [
      "pre-commit: src/a.ts is staged and has unstaged edits",
      "pre-commit: src/b.ts is staged and has unstaged edits",
      "Stage the remaining edits or discard them, then commit again.",
      "",
    ].join("\n"),
  );
});

function isErrorText(
  value: readonly [readonly string[], readonly string[]] | string,
): value is string {
  return typeof value === "string";
}
