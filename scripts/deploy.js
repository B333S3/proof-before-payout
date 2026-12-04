// Deploy ProofBeforePayout via Hashio relay with ethers (forge script hits a
// relay eth_getBlockByHash quirk). Key stays in .env, never on argv.
import 'dotenv/config';
import { readFileSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { env, RELAY } from '../lib/hcs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const envText = readFileSync(join(ROOT, '.env'), 'utf8');
if (/^ESCROW_ADDRESS=0x[0-9a-fA-F]{40}/m.test(envText)) {
  console.log('ESCROW_ADDRESS already in .env, skipping deploy');
  process.exit(0);
}
const artifact = JSON.parse(readFileSync(join(ROOT, 'out/ProofBeforePayout.sol/ProofBeforePayout.json'), 'utf8'));
const provider = new ethers.JsonRpcProvider(RELAY);
const wallet = new ethers.Wallet(env('OPERATOR_KEY_HEX'), provider);
const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
console.log('deploying from', wallet.address);
const contract = await factory.deploy();
console.log('deploy tx:', contract.deploymentTransaction().hash);
await contract.waitForDeployment();
const address = await contract.getAddress();
console.log('ProofBeforePayout deployed at:', address);
appendFileSync(join(ROOT, '.env'), `ESCROW_ADDRESS=${address}\n`);
