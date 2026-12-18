import { beforeAll, expect, test } from "bun:test";
import { type } from "arktype";
import { join } from "node:path";

const kib = 1024;
const maxUnpackedBytes = 500 * kib;
const maxDistFileBytes = 200 * kib;

const PackedFile = type({
  path: "string",
  size: "number",
});

const PackReport = type({
  unpackedSize: "number",
  files: PackedFile.array(),
});

const JsonText = type("string.json.parse");

let report: typeof PackReport.infer;
let bundle = "";

beforeAll(async () => {
  const root = join(import.meta.dir, "..");
  await removeDist(root);
  expect(await exitCode(root, ["bun", "run", "build"])).toBe(0);
  report = await packed(root);
  bundle = await Bun.file(join(root, "dist/index.js")).text();
});

test("the packed package stays within the publish size budget", () => {
  expect(report.unpackedSize).toBeLessThan(maxUnpackedBytes);
  const dist = report.files.filter(isDistFile);
  expect(dist.length).toBeGreaterThan(0);
  expect(dist.some(isMainBundle)).toBe(true);
  for (const file of dist) expect(file.size).toBeLessThan(maxDistFileBytes);
  expect(report.files.some(isBanner)).toBe(false);
  expect(importsPackage(bundle, "effect")).toBe(true);
  expect(importsPackage(bundle, "typescript")).toBe(true);
});

async function removeDist(root: string): Promise<void> {
  const proc = Bun.spawn(["rm", "-rf", join(root, "dist")], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = await new Response(proc.stderr).text();
  expect(await proc.exited, stderr).toBe(0);
}

async function exitCode(root: string, argv: readonly string[]): Promise<number> {
  const proc = Bun.spawn([...argv], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) console.error(stdout, stderr);
  return code;
}

async function packed(root: string): Promise<typeof PackReport.infer> {
  const proc = Bun.spawn(["npm", "pack", "--dry-run", "--json"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(code, stderr).toBe(0);
  return readPack(stdout);
}

function readPack(stdout: string): typeof PackReport.infer {
  const json = JsonText(stdout);
  if (json instanceof type.errors) throw new Error(json.summary);
  const reports = Array.isArray(json)
    ? json
    : typeof json === "object" && json !== null
      ? Object.values(json)
      : [];
  const checked = PackReport.array()(reports);
  if (checked instanceof type.errors) throw new Error(checked.summary);
  const report = checked[0];
  if (report === undefined) throw new Error("npm pack returned no package");
  return report;
}

function isDistFile(file: { readonly path: string }): boolean {
  return file.path.startsWith("dist/") || file.path.includes("/dist/");
}

function isMainBundle(file: { readonly path: string }): boolean {
  return file.path === "dist/index.js" || file.path.endsWith("/dist/index.js");
}

function isBanner(file: { readonly path: string }): boolean {
  return file.path.endsWith("docs/assets/banner.svg");
}

function importsPackage(source: string, name: string): boolean {
  return source.includes(`from"${name}"`) || source.includes(`from "${name}"`);
}
