export const QUALITY_REPORT_SCHEMA = "ts-quality/quality-report/v1" as const;
export const BASELINE_VERSION = 1 as const;

export type QualityReportFile = {
  path: string;
  violations: number;
  baseline: number;
  status: "ok" | "fail";
};

export type QualityReport = {
  schema: typeof QUALITY_REPORT_SCHEMA;
  tool: "mutate4ts";
  exitCode: number;
  ok: boolean;
  files: QualityReportFile[];
  totals: { files: number; violations: number; failed: number };
};

export type BaselineDocument = {
  version: typeof BASELINE_VERSION;
  files: Record<string, number>;
};

export type RenamePair = { from: string; to: string };

export function baselineFiles(doc: BaselineDocument): Record<string, number> {
  return doc.files;
}

export function renameFrom(pair: RenamePair): string {
  return pair.from;
}

export function renameTo(pair: RenamePair): string {
  return pair.to;
}

export function tallyReportFiles(files: readonly QualityReportFile[]): readonly [number, number] {
  const failed = files.filter((file) => file.status === "fail").length;
  const violations = files.reduce((sum, file) => sum + file.violations, 0);
  return [failed, violations];
}

export function reportExitCode(report: QualityReport): number {
  return report.exitCode;
}

export function reportOk(report: QualityReport): boolean {
  return report.ok;
}

export function reportFileCount(report: QualityReport): number {
  return report.files.length;
}

export function reportFirstPath(report: QualityReport): string | undefined {
  return report.files[0]?.path;
}

export function reportFailedTotal(report: QualityReport): number {
  return report.totals.failed;
}

export function reportViolationTotal(report: QualityReport): number {
  return report.totals.violations;
}
