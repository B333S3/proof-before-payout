// Coordinator — the single human trigger for the P0 demo loop.
// 1. Creates + funds the task on chain (10 HBAR, 1h delivery deadline,
//    1h verification deadline, 10 min self-repair window) and posts
//    TASK_CREATED to HCS.
// 2. Waits for the task to reach VERIFIED on chain (the chain is the source
//    of truth, not the first HCS event), then calls settle() and reads the
//    REAL receipt before posting SETTLEMENT_CONFIRMED. The coordinator never
//    trusts an agent's self-report — only the chain receipt.
//    If the task expires instead, it claims the refund the same way.
// Usage: node agents/coordinator.js [--fail]   (--fail makes the worker
//        deliberately submit a bad first solution, to demo REFUND or REPAIR)
import 'dotenv/config';
import { ethers } from 'ethers';
import { env, readTopicMessages, submitEvent, RELAY } from '../lib/hcs.js';
import { RULESET_HASH } from '../lib/ruleset.js';
import { createMainnetProvider, resolveConfiguredIdentities } from '../lib/ens.js';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ABI = (await import(join(ROOT, 'out/ProofBeforePayout.sol/ProofBeforePayout.json'), { with: { type: 'json' } })).default.abi;

const FAIL_MODE = process.argv.includes('--fail');

async function main() {
  const topicId = env('HCS_TOPIC_ID');
  const escrowAddress = env('ESCROW_ADDRESS');
  const provider = new ethers.JsonRpcProvider(RELAY);
  const customer = new ethers.Wallet(env('OPERATOR_KEY_HEX'), provider);
  const escrowRead = new ethers.Contract(escrowAddress, ABI, provider);
  const escrow = new ethers.Contract(escrowAddress, ABI, customer);

  // Worker/verifier EVM addresses are stored in .env as WORKER_EVM / VERIFIER_EVM.
  const workerEvm = env('WORKER_EVM');
  const verifierEvm = env('VERIFIER_EVM');

  // ENS identity step (off-chain, mainnet, read-only): if PAYER_ENS /
  // WORKER_ENS are configured, resolve them BEFORE any money moves and
  // bind the attestations into the TASK_CREATED audit event below. A
  // configured name that fails to resolve aborts task creation — the
  // identity check fails closed. Unconfigured names are skipped (the
  // demo accounts have no ENS names; none are invented for them).
  let identities = [];
  if (process.env.PAYER_ENS || process.env.WORKER_ENS) {
    const { provider, rpcUrl } = await createMainnetProvider({
      rpcUrls: process.env.ENS_RPC_URL ? [process.env.ENS_RPC_URL] : undefined,
    });
    identities = await resolveConfiguredIdentities(process.env, { provider });
    for (const idn of identities) {
      console.log(`[coordinator] ENS identity: ${idn.role} ${idn.ens.name} -> ${idn.ens.address} (reverse matches: ${idn.ens.reverseMatches}, via ${rpcUrl})`);
    }
  }

  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const verificationDeadline = deadline + 3600; // verifier gets its own hour
  const retryWindow = 600; // worker gets 10 minutes to self-repair once
  const amount = ethers.parseEther('10');

  console.log(`[coordinator] creating task: 10 HBAR, worker ${workerEvm}, verifier ${verifierEvm}`);
  const tx = await escrow.createTask(workerEvm, verifierEvm, deadline, verificationDeadline, retryWindow, RULESET_HASH, { value: amount });
  const receipt = await tx.wait();
  const taskId = Number(await escrowRead.nextTaskId()) - 1;
  console.log(`[coordinator] task ${taskId} FUNDED, tx ${receipt.hash} status=${receipt.status}`);

  await submitEvent(topicId, {
    event_id: `evt-${taskId}-created-${Date.now()}`,
    task_id: taskId,
    contract: escrowAddress,
    event_type: 'TASK_CREATED',
    producer: 'coordinator',
    artifact_hash: null,
    amount_hbar: '10',
    fail_mode: FAIL_MODE,
    // ENS identity attestations resolved above (empty when unconfigured).
    identity: identities.length ? identities : undefined,
  });

  // Wait for the on-chain terminal state (VERIFIED -> settle; EXPIRED -> refund).
  // A single relay timeout must not kill the run — retry the poll instead.
  console.log('[coordinator] waiting for on-chain VERIFIED status...');
  let final = null;
  for (let i = 0; i < 180; i++) {
    try {
      const t = await escrowRead.getTask(taskId);
      if (t.status === 2n || t.status === 3n || t.status === 4n || t.status === 5n) { final = t; break; }
    } catch (e) {
      console.log(`[coordinator] poll failed (${e.code || e.message}), retrying...`);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!final) throw new Error('task did not reach a terminal state within 15 min');

  let outcome;
  let settleTx = { hash: '' };
  if (final.status === 2n) {
    console.log(`[coordinator] VERIFIED, passed=${final.passed}`);
    // The relay can lose the tx response even when the tx lands on chain,
    // so never trust a single call failure: re-read the task first.
    try {
      const tx = await escrow.settle(taskId);
      const settleReceipt = await tx.wait();
      settleTx = tx;
      console.log(`[coordinator] settle tx ${settleReceipt.hash} status=${settleReceipt.status}`);
    } catch (e) {
      console.log(`[coordinator] settle call failed (${e.code || e.message}) — re-reading chain state...`);
    }
    const settled = await escrowRead.getTask(taskId);
    if (Number(settled.status) !== 3 && Number(settled.status) !== 4) {
      throw new Error(`settle did not land (status ${settled.status})`);
    }
    outcome = Number(settled.status) === 3 ? 'RELEASED' : 'REFUNDED';
    console.log(`[coordinator] -> ${outcome}`);
  } else if (final.status === 5n) {
    console.log('[coordinator] EXPIRED — claiming refund...');
    try {
      const tx = await escrow.claimRefund(taskId);
      const r = await tx.wait();
      settleTx = tx;
      console.log(`[coordinator] claimRefund tx ${r.hash} status=${r.status}`);
    } catch (e) {
      console.log(`[coordinator] claimRefund call failed (${e.code || e.message}) — re-reading chain state...`);
    }
    const settled = await escrowRead.getTask(taskId);
    if (Number(settled.status) !== 4) throw new Error(`refund did not land (status ${settled.status})`);
    outcome = 'REFUNDED';
    console.log(`[coordinator] -> ${outcome}`);
  } else {
    outcome = Number(final.status) === 3 ? 'RELEASED' : 'REFUNDED';
    console.log(`[coordinator] task already settled: ${outcome}`);
    settleTx = { hash: '' };
  }

  await submitEvent(topicId, {
    event_id: `evt-${taskId}-settled-${Date.now()}`,
    task_id: taskId,
    contract: escrowAddress,
    event_type: 'SETTLEMENT_CONFIRMED',
    producer: 'coordinator',
    artifact_hash: final.artifactHash,
    outcome,
    tx_hash: settleTx.hash || undefined,
  });
  console.log(`[coordinator] SETTLEMENT_CONFIRMED posted. Task ${taskId}: ${outcome}`);
  console.log(JSON.stringify({ taskId, outcome, createTx: receipt.hash, settleTx: settleTx.hash || null }, null, 2));
}

main().then(() => process.exit(0)).catch((e) => { console.error('[coordinator] FATAL', e.message); process.exit(1); });
