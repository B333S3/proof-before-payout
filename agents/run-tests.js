// Deterministic acceptance runner — the heart of "proof before payout".
// Runs the worker's solution.py in a subprocess (10s hard timeout) against
// 5 FIXED tests. No LLM judgement, no eval/exec of the solution in-process.
// Exit 0 + JSON on stdout. `passed` is true only when all 5 are green.
import { spawnSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TESTS = [
  { id: 'T01', desc: 'fib(0) == 0', check: 'fib(0) == 0' },
  { id: 'T02', desc: 'fib(1) == 1', check: 'fib(1) == 1' },
  { id: 'T03', desc: 'fib(10) == 55', check: 'fib(10) == 55' },
  { id: 'T04', desc: 'fib(20) == 6765', check: 'fib(20) == 6765' },
  { id: 'T05', desc: 'fib(-1) raises ValueError', check: 'raises ValueError' },
];

const HARNESS = `
import importlib.util, sys, json
spec = importlib.util.spec_from_file_location("solution", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
fib = mod.fib
results = []
def run(tid, fn):
    try:
        ok = fn()
        results.append({"id": tid, "pass": bool(ok), "error": None})
    except Exception as e:
        results.append({"id": tid, "pass": False, "error": type(e).__name__ + ": " + str(e)[:200]})
run("T01", lambda: fib(0) == 0)
run("T02", lambda: fib(1) == 1)
run("T03", lambda: fib(10) == 55)
run("T04", lambda: fib(20) == 6765)
def t05():
    try:
        fib(-1)
        return False
    except ValueError:
        return True
    except Exception:
        return False
run("T05", t05)
samples = []
for n in (5, 10, 15):
    try:
        samples.append({"n": n, "output": fib(n)})
    except Exception as e:
        samples.append({"n": n, "output": None, "error": type(e).__name__})
print(json.dumps({"results": results, "passed": all(r["pass"] for r in results), "samples": samples}))
`;

export function runAcceptanceTests(solutionPath, timeoutMs = 10000) {
  const harnessPath = join(tmpdir(), `pbp-harness-${process.pid}.py`);
  writeFileSync(harnessPath, HARNESS);
  try {
    const r = spawnSync('python3', [harnessPath, solutionPath], {
      timeout: timeoutMs,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    if (r.error) {
      return { passed: false, results: TESTS.map((t) => ({ id: t.id, pass: false, error: 'harness: ' + r.error.message })), samples: [], raw: r.stderr || '' };
    }
    if (r.status !== 0) {
      return { passed: false, results: TESTS.map((t) => ({ id: t.id, pass: false, error: 'exit ' + r.status })), samples: [], raw: (r.stderr || '').slice(0, 500) };
    }
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    return { passed: out.passed, results: out.results, samples: out.samples || [], raw: '' };
  } finally {
    try { unlinkSync(harnessPath); } catch { /* ignore */ }
  }
}

// CLI: node agents/run-tests.js <solution.py>
if (process.argv[1]?.endsWith('run-tests.js')) {
  const res = runAcceptanceTests(process.argv[2]);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.passed ? 0 : 1);
}
