import ts from "typescript";
import type { MutationSpan } from "./span.ts";

export function getSpanPosition(sourceFile: ts.SourceFile, span: MutationSpan) {
  const pos = ts.getLineAndCharacterOfPosition(sourceFile, span.start);

  return { line: pos.line + 1, column: pos.character };
}

export function extractOriginalText(sourceFile: ts.SourceFile, span: MutationSpan) {
  return sourceFile.text.slice(span.start, span.end);
}
