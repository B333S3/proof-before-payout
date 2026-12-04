// Worker Agent — listens for TASK_CREATED on HCS, really calls an LLM once
// per attempt to write the Fibonacci solution, hashes it, submits the hash
// on chain. The worker key CANNOT release funds (contract enforces it); it
// can only submit an artifact hash for its own task.
// v3: if the first attempt fails verification and the task enters RETRYABLE,
// the worker reads the failure from HCS, asks the LLM to fix exactly the
// failing tests, and submits once more. One repair round, ever.
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { env, readTopicMessages, submitEvent, sha256Hex, RELAY } from '../lib/hcs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = join(ROOT, 'artifacts');
const ABI = (await import(join(ROOT, 'out/ProofBeforePayout.sol/ProofBeforePayout.json'), { with: { type: 'json' } })).default.abi;

const TASK_SPEC = `Write a Python function fib(n) that returns the n-th Fibonacci number (fib(0)=0, fib(1)=1).
Rules: fib(-1) and any negative input MUST raise ValueError. Use iteration (no recursion).
Return ONLY the Python code, no explanation, no markdown fences.`;

async function generateWithDoubao(prompt) {
  // Real LLM call through the Ark helper (Doubao-Seed-2.1-pro, thinking off).
  const payload = JSON.stringify({
    messages: [{ role: 'user', content: prompt }],
    thinking: { type: 'disabled' },
  });
  const r = spawnSync('python3', ['/home/hatch/workspace/custom-connectors/custom.volcengine-ark/bin/ark_chat.py'], {
    input: payload, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error('ark call failed: ' + (r.stderr || r.stdout || '').slice(0, 300));
  const data = JSON.parse(r.stdout);
  let code = data.choices?.[0]?.message?.content || '';
  code = code.replace(/^```python\n?/i, '').replace(/^```\n?/, '').replace(/\n?```\s*$/, '').trim();
  if (!code.includes('def fib')) throw new Error('LLM output has no fib function');
  return code;
}

async function submitAttempt({ escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber, code, generator }) {
  const solutionPath = join(ARTIFACTS, `task-${taskId}-solution.py`);
  writeFileSync(solutionPath, code + '\n');
  const hash = sha256Hex(Buffer.from(code + '\n', 'utf8'));
  const manifest = { task_id: taskId, attempt: attemptNumber, files: ['solution.py'], sha256: hash, generator, version: attemptNumber };
  writeFileSync(join(ARTIFACTS, `task-${taskId}-manifest.json`), JSON.stringify(manifest, null, 2));
  console.log(`[worker] attempt ${attemptNumber} solution written, sha256=${hash}`);

  const tx = await escrow.submitArtifact(taskId, hash);
  const receipt = await tx.wait();
  console.log(`[worker] submitArtifact attempt ${attemptNumber} tx ${receipt.hash} status=${receipt.status}`);

  await submitEvent(topicId, {
    event_id: `evt-${taskId}-artifact-${attemptNumber}-${Date.now()}`,
    task_id: taskId,
    contract: escrowAddress,
    event_type: 'ARTIFACT_SUBMITTED',
    producer: 'worker-agent',
    attempt_number: attemptNumber,
    artifact_hash: hash,
    tx_hash: receipt.hash,
  });
  console.log(`[worker] ARTIFACT_SUBMITTED (attempt ${attemptNumber}) posted to HCS topic ${topicId}`);
  return hash;
}

async function waitForVerdict(topicId, escrowAddress, taskId, attemptNumber) {
  for (let i = 0; i < 120; i++) {
    const msgs = await readTopicMessages(topicId, { limit: 50, order: 'desc' });
    const hit = msgs.find(
      (m) =>
        m.event?.event_type === 'VERIFICATION_COMPLETED' &&
        m.event.task_id === taskId &&
        m.event.contract === escrowAddress &&
        m.event.attempt_number === attemptNumber
    );
    if (hit) return hit.event;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

async function repairRound({ escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber }) {
  const verdict = await waitForVerdict(topicId, escrowAddress, taskId, attemptNumber);
  if (!verdict) throw new Error(`no VERIFICATION_COMPLETED for attempt ${attemptNumber} within 10 min`);
  if (verdict.passed) {
    console.log(`[worker] attempt ${attemptNumber} PASSED — done.`);
    return;
  }
  const after = await escrowRead.getTask(taskId);
  if (after.status !== 6n) {
    console.log(`[worker] attempt ${attemptNumber} FAILED, task status ${after.status} — no retry, done.`);
    return;
  }
  const failed = (verdict.test_results || []).filter((r) => !r.pass).map((r) => `${r.id}${r.error ? ' (' + r.error + ')' : ''}`).join(', ');
  console.log(`[worker] attempt ${attemptNumber} FAILED (${failed}) — task RETRYABLE, repairing once...`);
  const prevPath = join(ARTIFACTS, `task-${taskId}-solution.py`);
  const codePrev = existsSync(prevPath) ? readFileSync(prevPath, 'utf8') : '(previous code not on disk)';
  const fixPrompt = `Your previous fib(n) solution failed these acceptance tests: ${failed}.\n` +
    `Previous code:\n${codePrev}\n` +
    `Fix ONLY the failing behavior. Rules: fib(0)=0, fib(1)=1, fib(-1) and any negative input MUST raise ValueError. Use iteration (no recursion).\n` +
    `Return ONLY the Python code, no explanation, no markdown fences.`;
  const code2 = process.env.FAIL_MODE === '2'
    ? `def fib(n):
    if n == 0:
        return 0
    if n == 1:
        return 1
    return fib(n - 1) + fib(n - 2)
`
    : await generateWithDoubao(fixPrompt);
  await submitAttempt({
    escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber: attemptNumber + 1,
    code: code2, generator: 'doubao-seed-2.1-pro (self-repair round)',
  });
  const verdict2 = await waitForVerdict(topicId, escrowAddress, taskId, attemptNumber + 1);
  console.log(`[worker] attempt ${attemptNumber + 1} verdict: ${verdict2 ? (verdict2.passed ? 'PASSED' : 'FAILED') : 'not seen'} — done.`);
}

async function main() {
  const topicId = env('HCS_TOPIC_ID');
  const escrowAddress = env('ESCROW_ADDRESS');
  const taskId = Number(process.argv[2] ?? 0);
  const failMode = process.env.FAIL_MODE === '1' || process.env.FAIL_MODE === '2';
  mkdirSync(ARTIFACTS, { recursive: true });

  const provider = new ethers.JsonRpcProvider(RELAY);
  const wallet = new ethers.Wallet(env('WORKER_KEY_HEX'), provider);
  const escrowRead = new ethers.Contract(escrowAddress, ABI, provider);
  const escrow = new ethers.Contract(escrowAddress, ABI, wallet);

  const task = await escrowRead.getTask(taskId);
  if (task.status !== 0n && task.status !== 6n) throw new Error(`task ${taskId} not FUNDED/RETRYABLE (status ${task.status})`);
  if (task.worker.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error(`task worker ${task.worker} != this agent ${wallet.address}`);
  }

  // Resume path: the task is already RETRYABLE (e.g. this worker crashed
  // after attempt 1 was verified). Skip straight to the repair round.
  if (task.status === 6n) {
    const retry = await escrowRead.getRetry(taskId);
    console.log(`[worker] task ${taskId} RETRYABLE, attemptCount=${retry.attemptCount}, retryDeadline=${retry.retryDeadline} (now ${Math.floor(Date.now() / 1000)})`);
    await repairRound({ escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber: 1 });
    return;
  }

  // Attempt 1.
  console.log(`[worker] task ${taskId} FUNDED, generating solution via Doubao...`);
  const code1 = failMode
    ? `def fib(n):\n    if n == 0:\n        return 0\n    if n == 1:\n        return 1\n    return fib(n - 1) + fib(n - 2)\n`
    : await generateWithDoubao(TASK_SPEC);
  await submitAttempt({
    escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber: 1,
    code: code1, generator: failMode ? 'fault-injection (deliberate T05 failure)' : 'doubao-seed-2.1-pro',
  });

  // Wait for the verdict; repair exactly once if the task goes RETRYABLE.
  await repairRound({ escrow, escrowRead, topicId, escrowAddress, taskId, attemptNumber: 1 });
}

main().then(() => process.exit(0)).catch((e) => { console.error('[worker] FATAL', e.message); process.exit(1); });
