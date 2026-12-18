import { test, expect, describe } from "bun:test";
import { mutationSpan } from "../engine/ast/span.ts";
import { parseSourceFile } from "../engine/ast/traverse.ts";
import { findAllMutations } from "./registry.ts";
import { mutationSite } from "./types.ts";

function binarySites(src: string) {
  const sf = parseSourceFile(src, "test.ts");
  const sites = findAllMutations(sf, "test.ts");

  return sites.filter((s) => s.category.kind === "binary");
}

describe("binary mutations", () => {
  test("mutates + to -", () => {
    const sites = binarySites("function f(a: number, b: number) { return a + b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: `+`, mutatedText: "-" }));
  });

  test("mutates - to +", () => {
    const sites = binarySites("function f(a: number, b: number) { return a - b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "-", mutatedText: `+` }));
  });

  test("mutates * to /", () => {
    const sites = binarySites("function f(a: number, b: number) { return a * b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "*", mutatedText: "/" }));
  });

  test("mutates / to *", () => {
    const sites = binarySites("function f(a: number, b: number) { return a / b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "/", mutatedText: "*" }));
  });

  test("mutates && to ||", () => {
    const sites = binarySites("function f(a: boolean, b: boolean) { return a && b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "&&", mutatedText: "||" }),
    );
  });

  test("mutates || to &&", () => {
    const sites = binarySites("function f(a: boolean, b: boolean) { return a || b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "||", mutatedText: "&&" }),
    );
  });

  test("mutates == to !=", () => {
    const sites = binarySites("function f(a: number, b: number) { return a == b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "==", mutatedText: "!=" }),
    );
  });

  test("mutates != to ==", () => {
    const sites = binarySites("function f(a: number, b: number) { return a != b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "!=", mutatedText: "==" }),
    );
  });

  test("mutates === to !==", () => {
    const sites = binarySites("function f(a: number, b: number) { return a === b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "===", mutatedText: "!==" }),
    );
  });

  test("mutates !== to ===", () => {
    const sites = binarySites("function f(a: number, b: number) { return a !== b; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "!==", mutatedText: "===" }),
    );
  });

  test("mutates > to >=", () => {
    const sites = binarySites("function f(a: number, b: number) { return a > b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: ">", mutatedText: ">=" }));
  });

  test("mutates >= to >", () => {
    const sites = binarySites("function f(a: number, b: number) { return a >= b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: ">=", mutatedText: ">" }));
  });

  test("mutates < to <=", () => {
    const sites = binarySites("function f(a: number, b: number) { return a < b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "<", mutatedText: "<=" }));
  });

  test("mutates <= to <", () => {
    const sites = binarySites("function f(a: number, b: number) { return a <= b; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "<=", mutatedText: "<" }));
  });

  test("does not mutate operators inside string literals", () => {
    const sites = binarySites('const s = "a + b";');

    expect(sites).toHaveLength(0);
  });

  test("does not mutate operators inside comments", () => {
    const sites = binarySites("// a + b\nconst x = 42;");

    expect(sites).toHaveLength(0);
  });

  test("does not mutate + used for string concatenation with string literal", () => {
    const plus = String.fromCharCode(43);
    const sites = binarySites(`function f(s: string) { return s ${plus} " world"; }`);
    const plusSites = sites.filter((s) => s.originalText === `+`);

    expect(plusSites).toHaveLength(0);
  });

  test("does not mutate + used for string concatenation with template literal", () => {
    const sites = binarySites("function f(s: string) { return s + `!`; }");
    const plusSites = sites.filter((s) => s.originalText === `+`);

    expect(plusSites).toHaveLength(0);
  });
});

function unarySites(src: string) {
  const sf = parseSourceFile(src, "test.ts");
  const sites = findAllMutations(sf, "test.ts");

  return sites.filter((s) => s.category.kind === "unary");
}

describe("unary mutations", () => {
  test("mutates !expr to expr (remove ! prefix)", () => {
    const sites = unarySites("function f(x: boolean) { return !x; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "!x", mutatedText: "x" }));
  });

  test("mutates -expr to expr (remove unary -)", () => {
    const sites = unarySites("function f(x: number) { return -x; }");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "-x", mutatedText: "x" }));
  });

  test("ignores unsupported unary operators", () => {
    const sites = unarySites("function f(x: number) { return +x; }");

    expect(sites).toHaveLength(0);
  });
});

function literalSites(src: string) {
  const sf = parseSourceFile(src, "test.ts");
  const sites = findAllMutations(sf, "test.ts");

  return sites.filter((s) => s.category.kind === "literal");
}

describe("literal mutations", () => {
  test("mutates true to false", () => {
    const sites = literalSites("const x = true;");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "true", mutatedText: "false" }),
    );
  });

  test("mutates false to true", () => {
    const sites = literalSites("const x = false;");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "false", mutatedText: "true" }),
    );
  });

  test("mutates 0 to 1", () => {
    const sites = literalSites("const x = 0;");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "0", mutatedText: "1" }));
  });

  test("mutates 1 to 0", () => {
    const sites = literalSites("const x = 1;");

    expect(sites).toContainEqual(expect.objectContaining({ originalText: "1", mutatedText: "0" }));
  });

  test("does not mutate numeric literals other than 0 and 1", () => {
    const sites = literalSites("const x = 42;");

    expect(sites).toHaveLength(0);
  });
});

function nullReturnSites(src: string) {
  const sf = parseSourceFile(src, "test.ts");
  const sites = findAllMutations(sf, "test.ts");

  return sites.filter((s) => s.category.kind === "null-return");
}

describe("null-return mutations", () => {
  test("mutates return expr to return null", () => {
    const sites = nullReturnSites("function f() { return 42; }");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "42", mutatedText: "null" }),
    );
  });

  test("does not mutate return null (already null)", () => {
    const sites = nullReturnSites("function f() { return null; }");

    expect(sites).toHaveLength(0);
  });

  test("does not mutate bare return with no expression", () => {
    const sites = nullReturnSites("function f() { return; }");

    expect(sites).toHaveLength(0);
  });

  test("mutates variable initializer to null", () => {
    const sites = nullReturnSites("const x = getValue();");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "getValue()", mutatedText: "null" }),
    );
  });

  test("does not mutate variable initializer that is already null", () => {
    const sites = nullReturnSites("const x = null;");
    const initSites = sites.filter((s) => s.description.includes("initializer"));

    expect(initSites).toHaveLength(0);
  });

  test("mutates assignment rhs to null", () => {
    const sites = nullReturnSites("let x; x = getValue();");

    expect(sites).toContainEqual(
      expect.objectContaining({ originalText: "getValue()", mutatedText: "null" }),
    );
  });

  test("does not mutate assignment rhs that is already null", () => {
    const sites = nullReturnSites("let x; x = null;");
    const assignSites = sites.filter((s) => s.description.includes("assigned"));

    expect(assignSites).toHaveLength(0);
  });
});

describe("mutation sites", () => {
  test("keeps the column it was given", () => {
    const site = mutationSite({
      filePath: "src/t.ts",
      span: mutationSpan(2, 6),
      originalText: "true",
      mutatedText: "false",
      category: { kind: "literal", from: "true", to: "false" },
      description: "d",
      line: 1,
      column: 7,
    });

    expect(site.column).toBe(7);
  });
});
