function identity<T>(value: T) {
  return value;
}

function toArray<T>(value: T) {
  return [value];
}

function compare(a: number, b: number) {
  return a < b;
}

export { identity, toArray, compare };
