import ts from "typescript";

export class MutationSpan {
  readonly #start: number;
  readonly #end: number;

  constructor(start: number, end: number) {
    this.#start = start;
    this.#end = end;
  }

  get start() {
    return this.#start;
  }

  get end() {
    return this.#end;
  }
}

export function mutationSpan(start: number, end: number) {
  return new MutationSpan(start, end);
}

export function toMutationSpan(node: ts.Node, sourceFile: ts.SourceFile) {
  return new MutationSpan(node.getStart(sourceFile), node.getEnd());
}
