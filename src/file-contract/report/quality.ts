export const QUALITY_REPORT_SCHEMA = "ts-quality/quality-report/v1" as const;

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

export function tallyReportFiles(files: readonly QualityReportFile[]) {
  const failed = files.filter((file) => file.status === "fail").length;
  const violations = files.reduce((sum, file) => sum + file.violations, 0);

  return [failed, violations];
}

export function reportExitCode(report: QualityReport) {
  return report.exitCode;
}

export function reportOk(report: QualityReport) {
  return report.ok;
}
