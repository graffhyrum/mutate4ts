const runs = new Set<Promise<unknown>>();

export function trackRun<T>(run: Promise<T>): Promise<T> {
  runs.add(run);
  void run.then(
    () => runs.delete(run),
    () => runs.delete(run),
  );
  return run;
}

export async function drainRuns(): Promise<void> {
  while (runs.size > 0) await Promise.allSettled([...runs]);
}
