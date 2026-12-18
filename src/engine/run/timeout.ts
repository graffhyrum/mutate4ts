const MIN_TIMEOUT_MS = 5000;

function computeTimeoutMs(baselineDurationMs: number, timeoutFactor: number) {
  return Math.ceil(Math.max(baselineDurationMs * timeoutFactor, MIN_TIMEOUT_MS));
}

export { computeTimeoutMs };
