const VALUE_FLAGS = new Set([
  "--timeout",
  "--rerun-each",
  "--retry",
  "--seed",
  "--coverage-reporter",
  "--coverage-dir",
  "--bail",
  "--test-name-pattern",
  "-t",
  "--reporter",
  "--reporter-outfile",
  "--max-concurrency",
  "--path-ignore-patterns",
  "--changed",
  "--parallel",
  "--parallel-delay",
  "--shard",
  "--timings",
]);

export function selectedTestCommand(
  command: readonly string[],
  testFiles: readonly string[],
): readonly string[] {
  const flags = flagsExcept(command.slice(2), (name) => name === "--bail");
  return [command[0] ?? "bun", "test", "--bail=1", ...flags, ...testFiles];
}

export function bailCommand(command: readonly string[]): readonly string[] {
  if (command[1] !== "test" || !isBunExecutable(command[0] ?? "bun")) return command;
  const args = command.slice(2);
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index] ?? "";
    if (token === "--") {
      kept.push(...args.slice(index));
      break;
    }
    const paired = pairedValue(args, index);
    if (flagName(token) === "--bail") {
      index += paired === undefined ? 0 : 1;
      continue;
    }
    kept.push(token);
    if (paired !== undefined) {
      kept.push(paired);
      index += 1;
    }
  }
  return [command[0] ?? "bun", "test", "--bail=1", ...kept];
}

function isBunExecutable(bin: string): boolean {
  const slash = Math.max(bin.lastIndexOf("/"), bin.lastIndexOf("\\"));
  return (slash === -1 ? bin : bin.slice(slash + 1)) === "bun";
}

export function coverageArgv(command: readonly string[], testFile: string): readonly string[] {
  const flags = flagsExcept(command.slice(2), isDroppedCoverageFlag);
  return [
    command[0] ?? "bun",
    "test",
    "--coverage",
    "--coverage-reporter=lcov",
    ...flags,
    testFile,
  ];
}

export function testPositionals(args: readonly string[]): string[] {
  const paths: string[] = [];
  let index = 0;
  while (index < args.length) {
    const token = args[index] ?? "";
    if (token === "--") {
      for (const rest of args.slice(index + 1)) paths.push(rest);
      break;
    }
    if (!token.startsWith("-")) {
      paths.push(token);
      index += 1;
      continue;
    }
    index = skipFlag(args, index);
  }
  return paths;
}

function flagsExcept(args: readonly string[], drop: (name: string) => boolean): string[] {
  const kept: string[] = [];
  let index = 0;
  while (index < args.length) {
    const token = args[index] ?? "";
    if (token === "--" || !token.startsWith("-")) {
      index += 1;
      continue;
    }
    const name = flagName(token);
    const paired = pairedValue(args, index);
    if (drop(name)) {
      index = paired === undefined ? index + 1 : index + 2;
      continue;
    }
    kept.push(token);
    if (paired !== undefined) kept.push(paired);
    index = paired === undefined ? index + 1 : index + 2;
  }
  return kept;
}

function isDroppedCoverageFlag(name: string): boolean {
  return name === "--bail" || name === "--coverage-dir" || name === "--coverage-reporter";
}

function skipFlag(args: readonly string[], index: number): number {
  return pairedValue(args, index) === undefined ? index + 1 : index + 2;
}

function pairedValue(args: readonly string[], index: number): string | undefined {
  const token = args[index] ?? "";
  if (token.includes("=")) return undefined;
  const next = args[index + 1];
  if (next === undefined || next.startsWith("-")) return undefined;
  if (!VALUE_FLAGS.has(flagName(token))) return undefined;
  return next;
}

function flagName(token: string): string {
  const eq = token.indexOf("=");
  return eq === -1 ? token : token.slice(0, eq);
}
