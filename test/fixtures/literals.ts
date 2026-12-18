const message = "1 + 2 === 3 && true || false";

const template = `result: ${1 + 2}`;

function realOperators(a: boolean, b: boolean): boolean {
  return a && b;
}

export { message, template, realOperators };
