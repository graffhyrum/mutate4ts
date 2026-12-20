import { Effect, Fiber } from "effect";
import { killActiveProcesses } from "../../engine/run/timeout.ts";

export function registerMutationInterrupt<A>(fiber: Fiber.Fiber<A, unknown>) {
  process.on("SIGINT", () => {
    killActiveProcesses();

    if (fiber.pollUnsafe() !== undefined) return;

    Effect.runFork(Fiber.interrupt(fiber));
  });
}
