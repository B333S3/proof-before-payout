// Verifier Agent — consumes ARTIFACT_SUBMITTED from HCS (Mirror Node poll,
// de-duplicated by event_id, scoped to this contract), re-checks the artifact
// hash against the on-chain hash, runs the 5 FIXED deterministic tests, then
// authorizes settlement on chain. The verifier key can ONLY authorize
// settlement — it cannot change payee or amount (contract enforces it).
// v3: hashes the artifact file BEFORE and AFTER the test run (TOCTOU check),
// binds the verdict to a canonical result JSON (taskId/attempt/artifact/
// ruleset), and loops once more if the task enters RETRYABLE.
import 'dotenv/config';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { env, readTopicMessages, submitEvent, sha256Hex, RELAY } from '../lib/hcs.js';
import { RULESET_HASH, resultHash, canonicalResult } from '../lib/ruleset.js';
import { runAcceptanceTests } from './run-tests.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACTS = join(ROOT, 'artifacts');
const ABI = (await import(join(ROOT, 'out/ProofBeforePayout.sol/ProofBeforePayout.json'), { with: { type: 'json' } })).default.abi;

async function waitForArtifact(topicId, escrowAddress, taskId, attemptNumber, seenSeq) {
  for (let i = 0; i < 120; i++) {
    const msgs = await readTopicMessages(topicId, { limit: 50, order: 'desc' });
    const hit = msgs.find(
      (m) =>
        m.event?.event_type === 'ARTIFACT_SUBMITTED' &&
        m.event.task_id === taskId &&
        m.event.contract === escrowAddress &&
        m.event.attempt_number === attemptNumber &&
        (seenSeq === undefined || m.sequence > seenSeq)
    );
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

async function main() {
  const topicId = env('HCS_TOPIC_ID');
  const escrowAddress = env('ESCROW_ADDRESS');
  const taskId = Number(process.argv[2] ?? 0);

  const provider = new ethers.JsonRpcProvider(RELAY);
  const wallet = new ethers.Wallet(env('VERIFIER_KEY_HEX'), provider);
  const escrowRead = new ethers.Contract(escrowAddress, ABI, provider);
  const escrow = new ethers.Contract(escrowAddress, ABI, wallet);

  // Resume support: if this verifier restarts mid-task, pick up from the
  // chain state instead of always starting at attempt 1.
  // DELIVERED + attemptCount N -> verify attempt N (already submitted).
  // RETRYABLE + attemptCount N -> attempt N is done; wait for N+1.
  const startTask = await escrowRead.getTask(taskId);
  const startRetry = await escrowRead.getRetry(taskId);
  if (startTask.status === 2n) {
    console.log(`[verifier] task ${taskId} already VERIFIED — nothing to do.`);
    return;
  }
  const startAttempt = startTask.status === 6n
    ? Number(startRetry.attemptCount) + 1
    : Math.max(1, Number(startRetry.attemptCount));
  if (startAttempt > 2) throw new Error(`task ${taskId} already exhausted its attempts`);

  let lastSeq;
  for (let attemptNumber = startAttempt; attemptNumber <= 2; attemptNumber++) {
    console.log(`[verifier] waiting for ARTIFACT_SUBMITTED task ${taskId} attempt ${attemptNumber}...`);
    const hit = await waitForArtifact(topicId, escrowAddress, taskId, attemptNumber, lastSeq);
    if (!hit) throw new Error(`no ARTIFACT_SUBMITTED for attempt ${attemptNumber} within 10 min`);
    lastSeq = hit.sequence;
    const artifactHash = hit.event.artifact_hash;

    const task = await escrowRead.getTask(taskId);
    const retry = await escrowRead.getRetry(taskId);
    if (task.status !== 1n) throw new Error(`task ${taskId} not DELIVERED (status ${task.status})`);
    if (Number(retry.attemptCount) !== attemptNumber) throw new Error('attempt number mismatch with chain');
    if (task.artifactHash.toLowerCase() !== artifactHash.toLowerCase()) {
      throw new Error('HCS hash != on-chain hash — refusing to verify');
    }
    const solutionPath = join(ARTIFACTS, `task-${taskId}-solution.py`);
    if (!existsSync(solutionPath)) throw new Error(`artifact file missing: ${solutionPath}`);
    // TOCTOU: hash the file we are about to execute, then hash it again after.
    const hashBefore = sha256Hex(readFileSync(solutionPath));
    if (hashBefore.toLowerCase() !== artifactHash.toLowerCase()) {
      throw new Error('artifact file hash != submitted hash — refusing to verify');
    }
    if (task.verifier.toLowerCase() !== wallet.address.toLowerCase()) {
      throw new Error(`task verifier ${task.verifier} != this agent ${wallet.address}`);
    }

    console.log(`[verifier] hash matches, running 5 fixed acceptance tests (attempt ${attemptNumber})...`);
    const result = runAcceptanceTests(solutionPath);
    const hashAfter = sha256Hex(readFileSync(solutionPath));
    if (hashAfter !== hashBefore) throw new Error('artifact file changed during test run — refusing to verify');
    for (const r of result.results) console.log(`[verifier] ${r.id}: ${r.pass ? 'PASS' : 'FAIL'}${r.error ? ' — ' + r.error : ''}`);
    console.log(`[verifier] verdict attempt ${attemptNumber}: ${result.passed ? 'PASS 5/5 -> RELEASE' : 'FAIL'}`);

    const canonical = canonicalResult(taskId, attemptNumber, artifactHash, RULESET_HASH, result.results, result.samples);
    const rHash = resultHash(taskId, attemptNumber, artifactHash, RULESET_HASH, result.results, result.samples);
    const sampleOutputs = [5, 10, 15].map((n) => {
      const s = (result.samples || []).find((x) => x.n === n);
      return s && typeof s.output === 'number' ? s.output : 0;
    });
    console.log(`[verifier] on-chain samples: fib(5)=${sampleOutputs[0]}, fib(10)=${sampleOutputs[1]}, fib(15)=${sampleOutputs[2]}`);
    const tx = await escrow.verify(taskId, result.passed, artifactHash, RULESET_HASH, rHash, attemptNumber, sampleOutputs);
    const receipt = await tx.wait();
    console.log(`[verifier] verify tx ${receipt.hash} status=${receipt.status}`);

    await submitEvent(topicId, {
      event_id: `evt-${taskId}-verify-${attemptNumber}-${Date.now()}`,
      task_id: taskId,
      contract: escrowAddress,
      event_type: 'VERIFICATION_COMPLETED',
      producer: 'verifier-agent',
      attempt_number: attemptNumber,
      artifact_hash: artifactHash,
      passed: result.passed,
      test_results: result.results,
      result_hash: rHash,
      tx_hash: receipt.hash,
    });
    console.log(`[verifier] VERIFICATION_COMPLETED (attempt ${attemptNumber}) posted to HCS topic ${topicId}`);

    const after = await escrowRead.getTask(taskId);
    if (after.status === 2n) return; // VERIFIED — final, settle will follow
    if (after.status === 6n) {
      console.log('[verifier] task RETRYABLE — waiting for the worker repair round...');
      continue;
    }
    throw new Error(`unexpected status after verify: ${after.status}`);
  }
  throw new Error('verifier loop ended without a final VERIFIED status');
}

main().then(() => process.exit(0)).catch((e) => { console.error('[verifier] FATAL', e.message); process.exit(1); });
