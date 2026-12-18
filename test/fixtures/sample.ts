function add(a: number, b: number) {
  return a + b;
}

function isPositive(n: number) {
  return n > 0;
}

function isEven(n: number) {
  return n % 2 === 0;
}

function negate(value: boolean) {
  return !value;
}

function getDefault() {
  return 1;
}

function check(a: boolean, b: boolean) {
  return a && b;
}

export { add, isPositive, isEven, negate, getDefault, check };
