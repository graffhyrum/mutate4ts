export const CACHE_VERSION = 1;

export function mutantKey(input: {
  readonly filePath: string;
  readonly start: number;
  readonly end: number;
  readonly originalText: string;
  readonly mutatedText: string;
  readonly sourceHash: string;
  readonly testsHash: string;
  readonly testCommand: string;
  readonly timeoutFactor: number;
}) {
  return hashContent(
    JSON.stringify({
      version: CACHE_VERSION,
      filePath: input.filePath,
      start: input.start,
      end: input.end,
      originalText: input.originalText,
      mutatedText: input.mutatedText,
      sourceHash: input.sourceHash,
      testsHash: input.testsHash,
      testCommand: input.testCommand,
      timeoutFactor: input.timeoutFactor,
    }),
  );
}

export function hashContent(text: string) {
  return hashBytes(new TextEncoder().encode(text));
}

export function hashBytes(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}
