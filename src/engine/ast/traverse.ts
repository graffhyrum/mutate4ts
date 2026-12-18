import ts from "typescript";

export function parseSourceFile(text: string, filePath: string) {
  return ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    detectScriptKind(filePath),
  );
}

export function walkAst(sourceFile: ts.SourceFile, visitor: (node: ts.Node) => void) {
  visitNode(sourceFile, visitor);
}

function visitNode(node: ts.Node, visitor: (node: ts.Node) => void): void {
  if (isTypeOnlyNode(node)) return;

  visitor(node);

  ts.forEachChild(node, (child) => visitNode(child, visitor));
}

export function isTypeOnlyNode(node: ts.Node) {
  return ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
}

export function detectScriptKind(filePath: string) {
  if (filePath.endsWith(".tsx") || filePath.endsWith(".jsx")) return ts.ScriptKind.TSX;

  return ts.ScriptKind.TS;
}
