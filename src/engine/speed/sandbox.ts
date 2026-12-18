import { cp, lstat, mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".mutate4ts-cache"]);

export class ProjectSandbox {
  readonly #root: string;
  readonly #owned: string;
  readonly #projectRoot: string;

  constructor(root: string, owned: string, projectRoot: string) {
    this.#root = root;
    this.#owned = owned;
    this.#projectRoot = projectRoot;
  }

  get root(): string {
    return this.#root;
  }

  mappedPath(filePath: string): string {
    return mapIntoSandbox(this.#root, this.#projectRoot, filePath);
  }

  duplicate(): Promise<ProjectSandbox> {
    return copySandbox(this.#root, this.#projectRoot);
  }

  async remove(): Promise<void> {
    await rm(this.#owned, { recursive: true, force: true });
  }
}

export async function createSandbox(projectRoot: string): Promise<ProjectSandbox> {
  return copySandbox(projectRoot, projectRoot);
}

async function copySandbox(sourceRoot: string, projectRoot: string): Promise<ProjectSandbox> {
  const owned = await mkdtemp(join(tmpdir(), "mutate4ts-sandbox-"));
  const root = join(owned, "work");
  await cp(sourceRoot, root, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => keepSource(sourceRoot, source),
  });
  await linkNodeModules(sourceRoot, root);
  await relaxCoverageThreshold(root);
  return new ProjectSandbox(root, owned, projectRoot);
}

function keepSource(root: string, source: string): boolean {
  const rel = relative(root, source);
  if (rel === "") return true;
  const parts = rel.split(sep);
  if (parts.some((part) => SKIP_DIRS.has(part))) return false;
  return parts[0] !== "coverage";
}

async function linkNodeModules(sourceRoot: string, destRoot: string): Promise<void> {
  const link = join(sourceRoot, "node_modules");
  const info = await lstat(link).catch(() => null);
  if (info === null) return;
  const target = info.isSymbolicLink() ? await readlink(link) : link;
  await symlink(target, join(destRoot, "node_modules"), "dir");
}

function mapIntoSandbox(sandboxRoot: string, projectRoot: string, filePath: string): string {
  const abs = isAbsolute(filePath) ? filePath : join(projectRoot, filePath);
  const rel = relative(projectRoot, abs);
  const dest = isInsideProject(rel) ? join(sandboxRoot, rel) : outsidePath(sandboxRoot, abs);
  const back = relative(sandboxRoot, dest);
  if (back.startsWith("..") || isAbsolute(back)) {
    throw new Error(`sandbox path escaped: ${filePath}`);
  }
  return dest;
}

function isInsideProject(rel: string): boolean {
  if (rel === "" || isAbsolute(rel)) return false;
  return rel.split(sep)[0] !== "..";
}

async function relaxCoverageThreshold(root: string): Promise<void> {
  const path = join(root, "bunfig.toml");
  const file = Bun.file(path);
  if (!(await file.exists())) return;
  const text = await file.text();
  const next = text.replace(/coverageThreshold\s*=\s*[^\n]+/g, "coverageThreshold = 0");
  if (next !== text) await Bun.write(path, next);
}

function outsidePath(sandboxRoot: string, abs: string): string {
  const stripped = abs.replace(/^[A-Za-z]:/, "").replace(/^[/\\]+/, "");
  return join(sandboxRoot, ".outside", stripped);
}
