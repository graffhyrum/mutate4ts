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

  get filePath(): string {
    return this.#filePath;
  }

  get span(): MutationSpan {
    return this.#span;
  }

  get originalText(): string {
    return this.#originalText;
  }

  get mutatedText(): string {
    return this.#mutatedText;
  }

  get category(): MutationCategory {
    return this.#category;
  }

  get description(): string {
    return this.#description;
  }

  get line(): number {
    return this.#line;
  }

  get column(): number {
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
}): MutationSite {
  return new MutationSite(init);
}

type MutatorDef<T extends ts.Node> = {
  readonly isTarget: (node: ts.Node) => node is T;
  readonly mutate: (
    node: T,
    sourceFile: ts.SourceFile,
    filePath: string,
  ) => readonly MutationSite[];
};

function adaptMutator<T extends ts.Node>(
  isTarget: (node: ts.Node) => node is T,
  mutate: (node: T, sf: ts.SourceFile, fp: string) => readonly MutationSite[],
): MutatorDef<ts.Node> {
  return {
    isTarget: (node: ts.Node): node is ts.Node => isTarget(node),
    mutate: (node: ts.Node, sf: ts.SourceFile, fp: string) =>
      isTarget(node) ? mutate(node, sf, fp) : [],
  };
}

export { adaptMutator };
export type { MutationCategory, MutatorDef };
