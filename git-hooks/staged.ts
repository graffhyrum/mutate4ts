import { type } from "arktype";

const Rename = type({ from: "string", to: "string" });

const Selection = type({
  schema: "string",
  files: "string[]",
  renames: Rename.array(),
  deletes: "string[]",
});

const SelectionText = type("string.json.parse").to(Selection);

export function readSelection(stdout: string) {
  const parsed = SelectionText(stdout);

  if (parsed instanceof type.errors) return selectorError(parsed.summary);

  return [parsed.files, parsed.renames.map(renameLine)];
}

function selectorError(summary: string) {
  return `file-selector: ${summary}`;
}

function renameLine(pair: { readonly from: string; readonly to: string }) {
  return `${pair.from}\t${pair.to}`;
}

export function partialMessage(paths: readonly string[]) {
  const lines = paths.map(partialLine);

  return `${lines.join("\n")}\nStage the remaining edits or discard them, then commit again.\n`;
}

export function partialPaths(porcelain: string) {
  const found: string[] = [];

  for (const line of porcelain.split("\n")) {
    const file = partialPath(line);

    if (file !== undefined) found.push(file);
  }

  return found;
}

function partialLine(file: string) {
  return `pre-commit: ${file} is staged and has unstaged edits`;
}

function partialPath(line: string) {
  const index = line.charAt(0);
  const work = line.charAt(1);

  if (line.length < 4 || !isMarked(index) || !isMarked(work)) return undefined;

  return pathOf(line.slice(3));
}

function isMarked(code: string) {
  return code !== " " && code !== "?";
}

function pathOf(rest: string) {
  const clean = rest.endsWith("\r") ? rest.slice(0, -1) : rest;
  const marker = " -> ";
  const at = clean.lastIndexOf(marker);
  const raw = at === -1 ? clean : clean.slice(at + marker.length);

  return unquote(raw);
}

function unquote(text: string) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;

  return text.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
}
