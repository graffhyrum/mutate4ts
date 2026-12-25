import { link, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCK_PATH = path.join(tmpdir(), "mutate4ts-cwd.lock");
const WAIT_MS = 15;

export async function exclusive<T>(run: () => Promise<T>, lockPath = LOCK_PATH) {
  await acquire(lockPath);

  try {
    return await run();
  } finally {
    await release(lockPath);
  }
}

async function acquire(lockPath: string) {
  const reclaimPath = `${lockPath}.reclaim`;

  for (;;) {
    if (await tryLink(lockPath, String(process.pid))) return;

    await reclaimStale(lockPath, reclaimPath);

    if (!isStale(await readOwner(lockPath))) await Bun.sleep(WAIT_MS);
  }
}

async function reclaimStale(lockPath: string, reclaimPath: string) {
  const reclaimOwner = `${process.pid}:${randomUUID()}`;

  if (!(await tryLink(reclaimPath, reclaimOwner))) {
    const owner = await readOwner(reclaimPath);

    if (isStale(owner)) await release(reclaimPath, owner);

    return;
  }

  try {
    if (isStale(await readOwner(lockPath))) await rm(lockPath, { force: true });
  } finally {
    await release(reclaimPath, reclaimOwner);
  }
}

async function release(lockPath: string, expectedOwner = String(process.pid)) {
  const owner = await readOwner(lockPath);

  if (owner === expectedOwner) await rm(lockPath, { force: true });
}

async function tryLink(lockPath: string, content: string) {
  const token = `${lockPath}.${process.pid}.${randomUUID()}`;

  await Bun.write(token, content);

  let owner = false;

  try {
    await link(token, lockPath);

    owner = true;
  } catch (error) {
    if (!isBusy(error)) throw error;
  } finally {
    await rm(token, { force: true });
  }

  return owner;
}

async function readOwner(lockPath: string) {
  try {
    return await Bun.file(lockPath).text();
  } catch {
    return "";
  }
}

function isStale(owner: string) {
  const pid = Number(owner.split(":")[0]);

  if (!Number.isInteger(pid) || pid <= 0) return true;

  try {
    process.kill(pid, 0);

    return false;
  } catch (error) {
    return isMissingProcess(error);
  }
}

function isBusy(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function isMissingProcess(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}
