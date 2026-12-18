import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const LOCK_PATH = path.join(tmpdir(), "mutate4ts-cwd.lock");

export async function exclusive<T>(run: () => Promise<T>, lockPath = LOCK_PATH) {
  const handle = await acquire(lockPath);

  try {
    return await run();
  } finally {
    await handle.close();

    await Bun.file(lockPath).delete();
  }
}

async function acquire(lockPath: string) {
  for (;;) {
    const handle = await openLock(lockPath);

    if (handle !== undefined) return handle;

    await Bun.sleep(15);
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

function isBusy(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}
