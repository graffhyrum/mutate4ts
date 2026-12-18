import { Effect, Fiber } from "effect";
import { killActiveProcesses } from "../../engine/run/timeout.ts";

export function registerMutationInterrupt<A>(fiber: Fiber.RuntimeFiber<A, unknown>) {
  process.on("SIGINT", () => {
    killActiveProcesses();

    if (fiber.unsafePoll() !== null) return;

    Effect.runFork(Fiber.interrupt(fiber));
  });
}
