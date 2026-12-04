// One-time setup: create Worker + Verifier ECDSA accounts from the operator
// (each funded with 50 test HBAR) and append their IDs/keys/EVM addresses
// to the local .env (chmod 600, never committed). Idempotent: skips if the
// accounts already exist in .env.
import 'dotenv/config';
import { appendFileSync, readFileSync } from 'node:fs';
import { Client, AccountCreateTransaction, PrivateKey, Hbar } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { env } from '../lib/hcs.js';

async function main() {
  const envText = readFileSync('.env', 'utf8');
  if (envText.includes('WORKER_ID=0.0.') && envText.includes('VERIFIER_ID=0.0.')) {
    console.log('agent accounts already in .env, skipping');
    return;
  }
  const client = Client.forTestnet();
  client.setOperator(env('OPERATOR_ID'), PrivateKey.fromStringECDSA(env('OPERATOR_KEY_HEX')));

  async function createAgent(name) {
    const key = PrivateKey.generateECDSA();
    const tx = await new AccountCreateTransaction()
      .setKey(key.publicKey)
      .setInitialBalance(new Hbar(50))
      .execute(client);
    const receipt = await tx.getReceipt(client);
    const id = receipt.accountId.toString();
    const evm = new ethers.Wallet('0x' + key.toStringRaw()).address;
    console.log(`${name}: ${id} evm=${evm}`);
    return { id, keyHex: '0x' + key.toStringRaw(), evm };
  }

  const worker = await createAgent('worker');
  const verifier = await createAgent('verifier');
  appendFileSync('.env', [
    '',
    `WORKER_ID=${worker.id}`,
    `WORKER_KEY_HEX=${worker.keyHex}`,
    `WORKER_EVM=${worker.evm}`,
    `VERIFIER_ID=${verifier.id}`,
    `VERIFIER_KEY_HEX=${verifier.keyHex}`,
    `VERIFIER_EVM=${verifier.evm}`,
    '',
  ].join('\n'));
  console.log('appended to .env (600)');
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
