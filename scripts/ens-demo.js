// ENS identity evidence run — real mainnet resolution, written to the
// project's real HCS audit topic and to a local audit log.
//
//   node scripts/ens-demo.js [ens-name] [--no-hcs]
//
// Default name: vitalik.eth — a long-lived public name used purely as a
// read-only resolution vector. No transaction is made on Ethereum; the
// only write is one IDENTITY_RESOLVED message on our own Hedera testnet
// audit topic (0.0.11716477), the same topic the escrow events use.
//
// The attestation binds three things together:
//   1. the ENS name -> EVM address resolution on mainnet (+ reverse check,
//      resolver contract, block height / timestamp as evidence), and
//   2. the operator's Hedera account (from .env OPERATOR_ID) with its EVM
//      alias read from Mirror Node,
//   3. an explicit correspondence statement: whether the ENS address is
//      the same key as the Hedera account (for a third-party vector name
//      it is NOT, and the record says so).
import 'dotenv/config';
import { appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, submitEvent } from '../lib/hcs.js';
import {
  createMainnetProvider,
  resolveEnsIdentity,
  fetchHederaEvmAlias,
  buildIdentityAttestation,
} from '../lib/ens.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const noHcs = args.includes('--no-hcs');
const ensName = args.find((a) => !a.startsWith('--')) || 'vitalik.eth';

async function main() {
  const rpcUrls = process.env.ENS_RPC_URL ? [process.env.ENS_RPC_URL] : undefined;
  const { provider, rpcUrl } = await createMainnetProvider({ rpcUrls });
  console.log(`[ens] mainnet RPC: ${rpcUrl}`);

  const ens = await resolveEnsIdentity(ensName, { provider });
  console.log(`[ens] ${ens.name} -> ${ens.address} (resolver ${ens.resolver}, block ${ens.blockNumber} @ ${ens.blockTimestamp}, reverse: ${ens.reverseName}, matches: ${ens.reverseMatches})`);

  const operatorId = env('OPERATOR_ID');
  let alias = null;
  try {
    alias = await fetchHederaEvmAlias(operatorId);
    console.log(`[ens] hedera operator ${operatorId} EVM alias: ${alias}`);
  } catch (e) {
    console.log(`[ens] hedera alias read failed: ${e.message}`);
  }

  const attestation = buildIdentityAttestation({
    role: 'counterparty',
    ens,
    hederaAccountId: operatorId,
    hederaEvmAlias: alias,
  });
  console.log('[ens] correspondence:', JSON.stringify(attestation.correspondence));

  const record = {
    kind: 'ENS_IDENTITY_ATTESTATION',
    rpc: rpcUrl,
    attestation,
    note: 'Read-only mainnet resolution. The vector name is a third-party public name: correspondence.controlsHederaAccount is false and is recorded as such. ENS evidence authorizes nothing; settlement remains Hedera-only.',
  };

  // Local audit log (append-only JSONL).
  const logPath = join(ROOT, 'artifacts', 'ens-audit-log.jsonl');
  appendFileSync(logPath, JSON.stringify({ ...record, loggedAt: new Date().toISOString() }) + '\n');
  console.log(`[ens] local audit log appended: ${logPath}`);

  // HCS audit trail — same topic as the escrow events. This message is the
  // on-chain counterpart of the local log line above: same attestation,
  // event_id below, topic sequence number returned by the receipt.
  if (!noHcs) {
    const topicId = env('HCS_TOPIC_ID');
    const eventId = `evt-ens-${ens.name}-${Date.now()}`;
    const { sequence } = await submitEvent(topicId, {
      event_id: eventId,
      task_id: null,
      contract: env('ESCROW_ADDRESS'),
      event_type: 'IDENTITY_RESOLVED',
      producer: 'ens-demo',
      identity: attestation,
    });
    console.log(`[ens] HCS IDENTITY_RESOLVED posted to topic ${topicId}, sequence ${sequence}, event_id ${eventId}`);
    record.hcs = { topicId, sequence, eventId };
  } else {
    console.log('[ens] --no-hcs: skipped HCS submission');
  }

  console.log(JSON.stringify(record, null, 2));
}

main().then(() => process.exit(0)).catch((e) => { console.error('[ens] FATAL', e.message); process.exit(1); });
