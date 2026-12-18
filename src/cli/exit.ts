export class CliExit extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}
