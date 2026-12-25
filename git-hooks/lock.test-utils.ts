import { open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCK_PATH = path.join(tmpdir(), "mutate4ts-cwd.lock");
const WAIT_MS = 15;

export async function exclusive<T>(run: () => Promise<T>, lockPath = LOCK_PATH) {
  const handle = await acquire(lockPath);

  try {
    return await run();
  } finally {
    await handle.close();

    await release(lockPath);
  }
}

async function acquire(lockPath: string) {
  for (;;) {
    const handle = await openLock(lockPath);

    if (handle !== undefined) {
      await handle.writeFile(String(process.pid));

      return handle;
    }

    if (isStale(await readOwner(lockPath))) {
      await rm(lockPath, { force: true });

      continue;
    }

    await Bun.sleep(WAIT_MS);
  }
}

async function openLock(lockPath: string) {
  try {
    return await open(lockPath, "wx");
  } catch (error) {
    if (isBusy(error)) return undefined;

    throw error;
  }
}

async function release(lockPath: string) {
  const owner = await readOwner(lockPath);

  if (owner === String(process.pid)) await rm(lockPath, { force: true });
}

async function readOwner(lockPath: string) {
  try {
    return await Bun.file(lockPath).text();
  } catch {
    return "";
  }
}

function isStale(owner: string) {
  const pid = Number(owner);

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
