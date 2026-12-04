// Shared helpers: env, HCS events, Mirror Node reads.
// HCS is the audit log + coordination channel (NOT a message queue, NOT
// a funding authorization). Every consumer de-duplicates by event_id and
// always re-reads contract state before acting.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { Client, TopicCreateTransaction, TopicMessageSubmitTransaction, PrivateKey, AccountId } from '@hiero-ledger/sdk';

export const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
export const RELAY = 'https://testnet.hashio.io/api';

export const EVENT_TYPES = [
  'TASK_CREATED',
  'ARTIFACT_SUBMITTED',
  'VERIFICATION_COMPLETED',
  'SETTLEMENT_CONFIRMED',
  'TASK_EXPIRED',
  'IDENTITY_RESOLVED',
];

export function env(name, required = true) {
  const v = process.env[name];
  if (required && !v) throw new Error(`missing env ${name} (see .env.example)`);
  return v;
}

export function operatorClient() {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(env('OPERATOR_ID')), PrivateKey.fromStringECDSA(env('OPERATOR_KEY_HEX')));
  client.setMaxAttempts(10);
  client.setRequestTimeout(120000);
  return client;
}

export function agentClient(idEnv, keyEnv) {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(env(idEnv)), PrivateKey.fromStringECDSA(env(keyEnv)));
  return client;
}

export async function submitEvent(topicId, event) {
  const client = operatorClient();
  const payload = JSON.stringify({
    ...event,
    schema_version: 1,
    timestamp: new Date().toISOString(),
  });
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(payload)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  return { sequence: receipt.topicSequenceNumber?.toString(), payload };
}

/** Read HCS messages for a topic via Mirror Node (public, no key).
 *  Messages over 1024 bytes arrive as multiple chunks sharing one
 *  initial_transaction_id — reassemble them before parsing. */
export async function readTopicMessages(topicId, { limit = 50, order = 'asc' } = {}) {
  const url = `${MIRROR}/topics/${topicId}/messages?limit=${limit}&order=${order}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`mirror read failed: ${res.status}`);
  const data = await res.json();
  const raw = data.messages || [];
  // Group chunks by their originating transaction; single-chunk messages
  // have no chunk_info (or total === 1).
  const groups = new Map();
  for (const m of raw) {
    const chunk = m.chunk_info;
    const key = chunk
      ? `${chunk.initial_transaction_id.account_id}-${chunk.initial_transaction_id.transaction_valid_start}-${chunk.initial_transaction_id.nonce}`
      : `single-${m.sequence_number}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const out = [];
  for (const [, chunks] of groups) {
    chunks.sort((a, b) => (a.chunk_info?.number || 1) - (b.chunk_info?.number || 1));
    const first = chunks[0];
    const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c.message, 'base64')));
    let event = null;
    try {
      event = JSON.parse(bytes.toString('utf8'));
    } catch { /* non-JSON message, ignore */ }
    out.push({ sequence: first.sequence_number, consensusTimestamp: first.consensus_timestamp, event });
  }
  out.sort((a, b) => (order === 'desc' ? b.sequence - a.sequence : a.sequence - b.sequence));
  return out;
}

/** Create the audit topic (one-time). Submit key = operator, so only we write. */
export async function createAuditTopic() {
  const client = operatorClient();
  console.log('submitting TopicCreateTransaction...');
  const tx = await new TopicCreateTransaction()
    .setTopicMemo('Proof Before Payout — audit timeline')
    .setSubmitKey(PrivateKey.fromStringECDSA(env('OPERATOR_KEY_HEX')).publicKey)
    .execute(client);
  console.log('submitted, waiting for receipt...');
  const receipt = await tx.getReceipt(client);
  return receipt.topicId.toString();
}

export function sha256Hex(buf) {
  return '0x' + createHash('sha256').update(buf).digest('hex');
}
