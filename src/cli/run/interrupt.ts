import { Effect, Fiber } from "effect";
import { killActiveProcesses } from "../../engine/run/runner.ts";

export function registerMutationInterrupt<A>(fiber: Fiber.RuntimeFiber<A, unknown>): void {
  process.on("SIGINT", () => {
    killActiveProcesses();
    if (fiber.unsafePoll() !== null) return;
    Effect.runFork(Fiber.interrupt(fiber));
  });
}
