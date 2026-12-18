import { readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

export async function sampleRunMemory(
  engine: string,
  rootPid: number,
): Promise<readonly [number, number]> {
  if (rootPid <= 0) return [0, 0];
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  let rssKb = 0;
  let count = 0;
  await Promise.all(
    pids.map(async (pid) => {
      if (!(await inProcessTree(pid, rootPid))) return;
      const base = `/proc/${pid}`;
      const [cwd, cmdline] = await Promise.all([
        readlink(join(base, "cwd")).catch(() => null),
        Bun.file(join(base, "cmdline"))
          .text()
          .catch(() => ""),
      ]);
      const isWorker = cwd !== null && cwd.includes("mutate4ts-sandbox-");
      const isEngine = cmdline.includes("src/index.ts") && cmdline.includes(engine);
      if (!isWorker && !isEngine) return;
      const statm = await Bun.file(join(base, "statm"))
        .text()
        .catch(() => null);
      const pages = statm === null ? Number.NaN : Number(statm.split(" ")[1]);
      if (!Number.isFinite(pages)) return;
      count += 1;
      rssKb += pages * 4;
    }),
  );
  return [rssKb, count];
}

async function inProcessTree(pid: string, rootPid: number): Promise<boolean> {
  let current = pid;
  for (let depth = 0; depth < 64; depth++) {
    if (Number(current) === rootPid) return true;
    const parent = await parentPid(current);
    if (parent === null || parent <= 1) return false;
    current = String(parent);
  }
  return false;
}

async function parentPid(pid: string): Promise<number | null> {
  const stat = await Bun.file(`/proc/${pid}/stat`)
    .text()
    .catch(() => null);
  if (stat === null) return null;
  const close = stat.lastIndexOf(")");
  if (close < 0) return null;
  const ppid = Number(stat.slice(close + 2).split(" ")[1]);
  return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
}
