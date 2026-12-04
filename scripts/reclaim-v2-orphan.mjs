// Reclaim the v2 orphan task 0 (10 HBAR) after its deadline: expire + claimRefund.
import 'dotenv/config';
import { ethers } from 'ethers';
const ABI = (await import('../out/ProofBeforePayout.sol/ProofBeforePayout.json', { with: { type: 'json' } })).default.abi;
const V2 = '0xD4CCFBE5b00c9C0B7AeA167b495bA86afeA8cd1e';
const provider = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
const wallet = new ethers.Wallet(process.env.OPERATOR_KEY_HEX, provider);
const c = new ethers.Contract(V2, ABI, wallet);
const t = await c.getTask(0);
console.log('status:', t.status.toString(), 'deadline:', t.deadline.toString(), 'now:', Math.floor(Date.now() / 1000));
if (Number(t.status) === 0) {
  const waitMs = (Number(t.deadline) - Math.floor(Date.now() / 1000) + 30) * 1000;
  if (waitMs > 0) { console.log(`waiting ${Math.round(waitMs / 1000)}s for deadline...`); await new Promise((r) => setTimeout(r, waitMs)); }
  const tx1 = await c.expire(0);
  console.log('expire tx', (await tx1.wait()).hash);
}
const tx2 = await c.claimRefund(0);
console.log('claimRefund tx', (await tx2.wait()).hash);
const after = await c.getTask(0);
console.log('status now:', after.status.toString(), '(4=REFUNDED)');
console.log('operator balance:', ethers.formatEther(await provider.getBalance(wallet.address)));
process.exit(0);
