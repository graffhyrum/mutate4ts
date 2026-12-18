const MIN_TIMEOUT_MS = 5000;

export const activePids = new Set<number>();

export function computeTimeoutMs(baselineDurationMs: number, timeoutFactor: number) {
  return Math.ceil(Math.max(baselineDurationMs * timeoutFactor, MIN_TIMEOUT_MS));
}

export function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);

    promise.then(
      (value) => {
        clearTimeout(timer);

        resolve(value);
      },
      () => {
        clearTimeout(timer);

        resolve(undefined);
      },
    );
  });
}

export function killActiveProcesses() {
  for (const pid of activePids) killProcessGroup(pid);
}

export function killProcessGroup(
  pid: number,
  kill: (pid: number, signal: string) => true = (target, signal) => process.kill(target, signal),
) {
  try {
    kill(-pid, "SIGKILL");
  } catch (err) {
    if (!isMissingProcess(err)) throw err;
  }
}

export function isMissingProcess(err: unknown) {
  return err instanceof Error && "code" in err && err.code === "ESRCH";
}
