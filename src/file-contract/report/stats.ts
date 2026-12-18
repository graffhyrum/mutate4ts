type ReportView = {
  readonly files: readonly { readonly path: string }[];
  readonly totals: { readonly failed: number; readonly violations: number };
};

export function reportFileCount(report: ReportView) {
  return report.files.length;
}

export function reportFirstPath(report: ReportView) {
  return report.files[0]?.path;
}

export function reportFailedTotal(report: ReportView) {
  return report.totals.failed;
}

export function reportViolationTotal(report: ReportView) {
  return report.totals.violations;
}
