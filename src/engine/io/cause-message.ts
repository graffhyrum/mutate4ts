function causeMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

export { causeMessage };
