import { expect, test, describe } from "bun:test";
import { partialMessage, partialPaths, readSelection } from "../../scripts/gate/staged.ts";

const document = {
  schema: "ts-quality/file-selector/v1",
  files: ["src/a.ts"],
  renames: [{ from: "src/old.ts", to: "src/a.ts" }],
  deletes: ["src/gone.ts"],
};

describe("readSelection", () => {
  test("reads a file-selector document", () => {
    expect(readSelection(`${JSON.stringify(document)}\n`)).toEqual([
      ["src/a.ts"],
      ["src/old.ts\tsrc/a.ts"],
    ]);
  });

  test("rejects text that is not the document", () => {
    expect(readSelection("not-json")).toEqual(expect.stringMatching(/^file-selector: /));
  });
});

describe("partialPaths", () => {
  test("a staged file with unstaged edits", () => {
    expect(partialPaths("MM src/a.ts")).toEqual(["src/a.ts"]);
  });

  test("a staged file with no unstaged edits", () => {
    expect(partialPaths("M  src/clean.ts")).toEqual([]);
  });

  test("a file with only unstaged edits", () => {
    expect(partialPaths(" M src/unstaged.ts")).toEqual([]);
  });

  test("an untracked file", () => {
    expect(partialPaths("?? src/new.ts")).toEqual([]);
  });

  test("an added file", () => {
    expect(partialPaths("A  src/added.ts")).toEqual([]);
  });

  test("a renamed file with unstaged edits", () => {
    expect(partialPaths("RM src/old.ts -> src/renamed.ts")).toEqual(["src/renamed.ts"]);
  });

  test("a renamed file with no unstaged edits", () => {
    expect(partialPaths("R  src/from.ts -> src/to.ts")).toEqual([]);
  });

  test("a quoted path", () => {
    expect(partialPaths('MM "src/quote.ts"')).toEqual(["src/quote.ts"]);
  });

  test("an escaped quote in a path", () => {
    expect(partialPaths(String.raw`MM "src/a\"b.ts"`)).toEqual(['src/a"b.ts']);
  });

  test("an escaped backslash in a path", () => {
    expect(partialPaths(String.raw`MM "src\\a.ts"`)).toEqual(["src\\a.ts"]);
  });

  test("a path with a trailing carriage return", () => {
    expect(partialPaths("MM src/crlf.ts\r")).toEqual(["src/crlf.ts"]);
  });

  test("a status line with no path", () => {
    expect(partialPaths("MM")).toEqual([]);
  });

  test("an empty line", () => {
    expect(partialPaths("")).toEqual([]);
  });

  test("all porcelain forms together", () => {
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
});

describe("partialMessage", () => {
  test("names every blocked path", () => {
    expect(partialMessage(["src/a.ts", "src/b.ts"])).toBe(
      [
        "pre-commit: src/a.ts is staged and has unstaged edits",
        "pre-commit: src/b.ts is staged and has unstaged edits",
        "Stage the remaining edits or discard them, then commit again.",
        "",
      ].join("\n"),
    );
  });
});
