import { signalExitCode } from "../step-result.ts";

export class SignalGuard {
  readonly #controller: AbortController;
  readonly #onSigint: () => void;
  readonly #onSigterm: () => void;
  #code: number | undefined;

  constructor(controller: AbortController) {
    this.#controller = controller;
    const onSignal = (signal: "SIGINT" | "SIGTERM") => () => {
      if (this.#code !== undefined) return;
      this.#code = signalExitCode(signal);
      this.#controller.abort();
    };
    this.#onSigint = onSignal("SIGINT");
    this.#onSigterm = onSignal("SIGTERM");
    process.on("SIGINT", this.#onSigint);
    process.on("SIGTERM", this.#onSigterm);
  }

  detach(): void {
    process.off("SIGINT", this.#onSigint);
    process.off("SIGTERM", this.#onSigterm);
  }

  terminationCode(): number | undefined {
    return this.#code;
  }
}

export function attachOsSignals(controller: AbortController): SignalGuard {
  return new SignalGuard(controller);
}

export function ttySize(): { readonly columns?: number; readonly rows?: number } {
  return {
    columns: process.stderr.columns,
    rows: process.stderr.rows,
  };
}
