import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");

const SHELL_TOKENS = [
  "bash",
  "sh",
  "zsh",
  "dash",
  "grep",
  "egrep",
  "fgrep",
  "xargs",
  "python",
  "python3",
];
const SHELL_OPERATORS = ["&&", "||", "|", ";", ">", "<", "$(", "`"];

function scriptViolations(scripts: Record<string, string>): string[] {
  const violations: string[] = [];
  for (const [name, command] of Object.entries(scripts)) {
    const text = unquoted(command);
    let atCommand = true;
    for (const word of text.split(/\s+/)) {
      if (SHELL_OPERATORS.includes(word)) {
        atCommand = true;
        continue;
      }
      if (atCommand && SHELL_TOKENS.includes(word))
        violations.push(`${name}: calls ${word} (${command})`);
      atCommand = false;
    }
    for (const operator of SHELL_OPERATORS) {
      if (text.includes(operator)) violations.push(`${name}: uses shell ${operator} (${command})`);
    }
  }
  return violations;
}

function unquoted(command: string): string {
  return command.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, " ");
}

describe("repository configuration", () => {
  test("the coverage threshold stays at 0.95 with no ignore pattern", async () => {
    const bunfig = await Bun.file(join(projectRoot, "bunfig.toml")).text();
    const parsed = Bun.TOML.parse(bunfig) as { test?: { coverageThreshold?: number } };
    expect(parsed.test?.coverageThreshold ?? 0).toBeGreaterThanOrEqual(0.95);
    expect(bunfig).not.toMatch(/coverageIgnore|coverageExclude/);
  });

  test("package scripts stay Bun and TypeScript", async () => {
    const pkg = (await Bun.file(join(projectRoot, "package.json")).json()) as {
      scripts: Record<string, string>;
    };
    expect(scriptViolations(pkg.scripts)).toEqual([]);
  });

  test("scriptViolations names a shell script and accepts a Bun one", () => {
    expect(scriptViolations({ bad: "grep foo src | xargs bun test" })).toEqual([
      "bad: calls grep (grep foo src | xargs bun test)",
      "bad: calls xargs (grep foo src | xargs bun test)",
      "bad: uses shell | (grep foo src | xargs bun test)",
    ]);
    expect(
      scriptViolations({
        good: "bun test src/cli",
        env: "AGENT=1 bun test --coverage",
        quoted: `bun -e 'console.log("a;b")'`,
        argument: "bun test grep",
      }),
    ).toEqual([]);
  });
});
