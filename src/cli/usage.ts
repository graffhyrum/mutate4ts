export const USAGE = `Usage: mutate4ts [options] [sourceFile]

Options:
  --files <path>        Target file (repeatable)
  --files-from <path>   Read target paths from file or - for stdin
  --renames-from <path> Baseline rename pairs (from<TAB>to per line)
  --report json         Emit machine-readable quality report on stdout
  --baseline <path>     Baseline file (default: .quality/mutate4ts-baseline.json)
  --update-baseline     Shrink stored counts after a passing run
  --seed                Create baseline from current violations (full scan only)
  --scan                List mutation sites without running tests
  --test-command CMD    Test command to run (default: "bun test")
  --lines N,N,...       Restrict mutations to specific lines
  --timeout-factor N    Timeout multiplier for test runs (default: 2)
  --concurrency N       Parallel mutant workers (default: CPU count)
  --no-cache            Ignore saved mutant results and run every mutant
  --verbose             Show detailed output
  --help                Show this help message`;
