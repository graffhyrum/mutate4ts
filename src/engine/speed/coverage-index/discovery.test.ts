import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coverageDirectory } from "./discovery.ts";

async function withBunfig(text: string) {
  const root = await mkdtemp(join(tmpdir(), "mutate4ts-cov-dir-"));

  try {
    await Bun.write(join(root, "bunfig.toml"), text);

    return await coverageDirectory(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a missing bunfig uses the default coverage directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "mutate4ts-cov-dir-"));

  try {
    expect(await coverageDirectory(root)).toBe("coverage");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("quoted and bare coverageDir values are read", async () => {
  expect(await withBunfig('[test]\ncoverageDir = "cov"\n')).toBe("cov");

  expect(await withBunfig("[test]\ncoverageDir = cov\n")).toBe("cov");

  expect(await withBunfig('[test]\ncoverageDir = "./out dir"\n')).toBe("./out dir");
});

test("inline comments do not leak into the directory", async () => {
  expect(await withBunfig('[test]\ncoverageDir = "cov" # note\n')).toBe("cov");

  expect(await withBunfig('[test]\ncoverageDir = "co#v"\n')).toBe("co#v");
});

test("a commented-out coverageDir is ignored", async () => {
  expect(await withBunfig('[test]\n# coverageDir = other\ncoverageDir = "cov"\n')).toBe("cov");

  expect(await withBunfig("[test]\n# coverageDir = other\n")).toBe("coverage");
});
