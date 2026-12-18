export function parseLcov(text: string, roots: readonly string[]): Map<string, Set<number>> {
  const hits = new Map<string, Set<number>>();
  let current: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    current = nextRecord(hits, current, line, roots);
  }
  return hits;
}

function nextRecord(
  hits: Map<string, Set<number>>,
  current: string | null,
  line: string,
  roots: readonly string[],
): string | null {
  if (line.startsWith("SF:")) return coverageFileKey(line.slice(3), roots);
  if (line === "end_of_record") return null;
  if (current === null || !line.startsWith("DA:")) return current;
  recordHit(hits, current, line.slice(3));
  return current;
}

function recordHit(hits: Map<string, Set<number>>, file: string, body: string): void {
  const comma = body.indexOf(",");
  if (comma === -1) return;
  const lineNo = Number(body.slice(0, comma));
  const count = Number(body.slice(comma + 1));
  if (!Number.isInteger(lineNo) || !(count > 0)) return;
  let set = hits.get(file);
  if (set === undefined) {
    set = new Set();
    hits.set(file, set);
  }
  set.add(lineNo);
}

function coverageFileKey(sf: string, roots: readonly string[]): string | null {
  const posixSf = sf.trim().replaceAll("\\", "/");
  for (const root of roots) {
    const normalized = root.replaceAll("\\", "/").replace(/\/$/, "");
    if (posixSf.startsWith(`${normalized}/`))
      return cleanRelative(posixSf.slice(normalized.length + 1));
  }
  if (posixSf.startsWith("/")) return null;
  return cleanRelative(posixSf);
}

function cleanRelative(rel: string): string | null {
  const cleaned = rel.startsWith("./") ? rel.slice(2) : rel;
  if (cleaned === "" || cleaned.split("/").includes("..")) return null;
  return cleaned;
}
