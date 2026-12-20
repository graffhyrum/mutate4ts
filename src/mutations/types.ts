import ts from "typescript";
import type { MutationSpan } from "../engine/ast/span.ts";

type MutationCategory =
  | { readonly kind: "binary"; readonly from: string; readonly to: string }
  | { readonly kind: "unary"; readonly operator: "!" | "-" }
  | { readonly kind: "literal"; readonly from: string; readonly to: string }
  | { readonly kind: "null-return" };

export class MutationSite {
  readonly #filePath: string;
  readonly #span: MutationSpan;
  readonly #originalText: string;
  readonly #mutatedText: string;
  readonly #category: MutationCategory;
  readonly #description: string;
  readonly #line: number;
  readonly #column: number;

  constructor(init: {
    readonly filePath: string;
    readonly span: MutationSpan;
    readonly originalText: string;
    readonly mutatedText: string;
    readonly category: MutationCategory;
    readonly description: string;
    readonly line: number;
    readonly column: number;
  }) {
    this.#filePath = init.filePath;
    this.#span = init.span;
    this.#originalText = init.originalText;
    this.#mutatedText = init.mutatedText;
    this.#category = init.category;
    this.#description = init.description;
    this.#line = init.line;
    this.#column = init.column;
  }

  get filePath() {
    return this.#filePath;
  }

  get span() {
    return this.#span;
  }

  get originalText() {
    return this.#originalText;
  }

  get mutatedText() {
    return this.#mutatedText;
  }

  get category() {
    return this.#category;
  }

  get description() {
    return this.#description;
  }

  get line() {
    return this.#line;
  }

  get column() {
    return this.#column;
  }
}

export function mutationSite(init: {
  readonly filePath: string;
  readonly span: MutationSpan;
  readonly originalText: string;
  readonly mutatedText: string;
  readonly category: MutationCategory;
  readonly description: string;
  readonly line: number;
  readonly column: number;
}) {
  return new MutationSite(init);
}

type IsTarget<T extends ts.Node> = (node: ts.Node) => node is T;

type MutatorDef<T extends ts.Node> = {
  readonly isTarget: IsTarget<T>;
  readonly mutate: (
    node: T,
    sourceFile: ts.SourceFile,
    filePath: string,
  ) => readonly MutationSite[];
};

function adaptMutator<T extends ts.Node>(
  isTarget: IsTarget<T>,
  mutate: (node: T, sf: ts.SourceFile, fp: string) => readonly MutationSite[],
) {
  function isAdaptedTarget(node: ts.Node): node is ts.Node {
    return isTarget(node);
  }

  return {
    isTarget: isAdaptedTarget,
    mutate: (node: ts.Node, sf: ts.SourceFile, fp: string) =>
      isTarget(node) ? mutate(node, sf, fp) : [],
  };
}

export { adaptMutator };

export type { MutationCategory, MutatorDef };
