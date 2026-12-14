export type PreCommitMetric = {
  readonly timestamp: string;
  readonly hook: "pre-commit";
  readonly durationMs: number;
  readonly fileCount: number;
  readonly exitCode: number;
  readonly failedStep: string | null;
};

export type PushMetric = {
  readonly timestamp: string;
  readonly hook: string;
  readonly durationMs: number;
  readonly exitCode: number;
};

export async function appendMetric(
  file: string,
  record: PreCommitMetric | PushMetric,
): Promise<void> {
  const current = Bun.file(file);
  const previous = (await current.exists()) ? await current.text() : "";
  const body = previous.length === 0 || previous.endsWith("\n") ? previous : `${previous}\n`;
  await Bun.write(file, `${body}${JSON.stringify(record)}\n`);
}
