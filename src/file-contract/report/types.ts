export const BASELINE_VERSION = 1 as const;

export type BaselineDocument = {
  version: typeof BASELINE_VERSION;
  files: Record<string, number>;
};

export type RenamePair = { from: string; to: string };

export function baselineFiles(doc: BaselineDocument) {
  return doc.files;
}

export function renameFrom(pair: RenamePair) {
  return pair.from;
}

export function renameTo(pair: RenamePair) {
  return pair.to;
}
