// ENS identity resolution — Ethereum mainnet, read-only.
//
// Why this exists: the escrow flow on Hedera identifies parties by EVM
// address (chain 296 uses the same address space as Ethereum). An EVM
// address alone is not a human identity. Before a task is created, the
// coordinator can resolve a counterparty's ENS name on Ethereum mainnet
// to the EVM address it controls, reverse-check that the address claims
// the same name back, and bind the result into the HCS audit trail as an
// IDENTITY_RESOLVED event / the `identity` field of TASK_CREATED.
//
// Scope, stated plainly: ENS resolution happens OFF chain on mainnet.
// It moves no money and authorizes nothing — exactly like HCS, it is
// evidence, not a funding authorization. The escrow contract never sees
// ENS names; it keeps settling purely on EVM addresses and verdicts.
import { ethers } from 'ethers';

// Public mainnet RPC endpoints, tried in order until one answers.
// Override with ENS_RPC_URL (single URL) if a private endpoint is wanted.
export const DEFAULT_MAINNET_RPCS = [
  'https://ethereum-rpc.publicnode.com',
  'https://eth.drpc.org',
  'https://1rpc.io/eth',
  'https://rpc.mevblocker.io',
];

const RPC_TIMEOUT_MS = 10_000;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

/** Create a mainnet provider, falling back across the RPC list.
 *  `providerFactory` is injectable for tests. */
export async function createMainnetProvider({ rpcUrls, providerFactory } = {}) {
  const urls = rpcUrls && rpcUrls.length ? rpcUrls : DEFAULT_MAINNET_RPCS;
  const factory = providerFactory || ((url) => new ethers.JsonRpcProvider(url, 1));
  const errors = [];
  for (const url of urls) {
    const provider = factory(url);
    try {
      const blockNumber = await withTimeout(provider.getBlockNumber(), RPC_TIMEOUT_MS, `getBlockNumber via ${url}`);
      return { provider, rpcUrl: url, blockNumber };
    } catch (e) {
      errors.push(`${url}: ${e.message}`);
    }
  }
  throw new Error(`no mainnet RPC reachable: ${errors.join(' | ')}`);
}

/** Forward + reverse resolution of one ENS name, with the chain evidence
 *  (resolver contract, block height, block timestamp) the audit trail needs.
 *  Throws if the name does not resolve to an address. */
export async function resolveEnsIdentity(name, { provider } = {}) {
  if (typeof name !== 'string' || !name.includes('.')) {
    throw new Error(`invalid ENS name: ${name}`);
  }
  const normalized = name.trim().toLowerCase();
  const address = await provider.resolveName(normalized);
  if (!address) throw new Error(`ENS name did not resolve: ${normalized}`);
  const resolverObj = await provider.getResolver(normalized);
  const blockNumber = await provider.getBlockNumber();
  const block = await provider.getBlock(blockNumber);
  const reverseName = await provider.lookupAddress(address);
  return {
    name: normalized,
    address,
    resolver: resolverObj ? resolverObj.address : null,
    reverseName: reverseName || null,
    // The address's primary name points back at the queried name.
    reverseMatches: !!reverseName && reverseName.toLowerCase() === normalized,
    network: 'mainnet',
    chainId: 1,
    blockNumber,
    blockTimestamp: block ? new Date(block.timestamp * 1000).toISOString() : null,
    resolvedAt: new Date().toISOString(),
  };
}

/** Reverse-only lookup: the primary ENS name an address claims, or null. */
export async function lookupEnsName(address, { provider } = {}) {
  if (!ethers.isAddress(address)) throw new Error(`invalid EVM address: ${address}`);
  return (await provider.lookupAddress(address)) || null;
}

/** A Hedera account's EVM alias, read from Mirror Node (public, no key).
 *  ECDSA accounts on Hedera have an EVM address in the same 20-byte
 *  address space the escrow contract uses — that alias is the bridge
 *  between a Hedera account id (0.0.x) and the EVM world ENS lives in. */
export async function fetchHederaEvmAlias(accountId, { mirrorBase = 'https://testnet.mirrornode.hedera.com/api/v1', fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${mirrorBase}/accounts/${accountId}`);
  if (!res.ok) throw new Error(`mirror account read failed: ${res.status}`);
  const data = await res.json();
  if (!data.evm_address) throw new Error(`account ${accountId} has no EVM alias`);
  return data.evm_address;
}

/** Bind one resolved ENS identity to one Hedera party of the escrow flow.
 *  `correspondence` states exactly what was and was not checked:
 *  - sameAddressSpace: the ENS-resolved address is a valid EVM address,
 *    directly usable as a party address on Hedera EVM (chain 296).
 *  - controlsHederaAccount: true ONLY if the ENS-resolved address equals
 *    the Hedera account's EVM alias (same key controls both). For a
 *    third-party name this is false and we say so — the attestation then
 *    proves the counterparty's mainnet identity, not account control. */
export function buildIdentityAttestation({ role, ens, hederaAccountId = null, hederaEvmAlias = null }) {
  const sameAddressSpace = !!ens && ethers.isAddress(ens.address);
  const controlsHederaAccount =
    sameAddressSpace && !!hederaEvmAlias && ens.address.toLowerCase() === hederaEvmAlias.toLowerCase();
  return {
    role,
    ens: ens
      ? {
          name: ens.name,
          address: ens.address,
          resolver: ens.resolver,
          reverseName: ens.reverseName,
          reverseMatches: ens.reverseMatches,
          network: ens.network,
          chainId: ens.chainId,
          blockNumber: ens.blockNumber,
          blockTimestamp: ens.blockTimestamp,
          resolvedAt: ens.resolvedAt,
        }
      : null,
    hedera: hederaAccountId ? { accountId: hederaAccountId, evmAlias: hederaEvmAlias } : null,
    correspondence: { sameAddressSpace, controlsHederaAccount },
  };
}

/** Resolve the ENS identities configured for the escrow flow.
 *  Reads PAYER_ENS / WORKER_ENS from the given env map. Unset names are
 *  skipped (the demo accounts have no ENS names — we do not invent any).
 *  A configured name that fails to resolve throws: identity checks fail
 *  closed, they do not silently pass. */
export async function resolveConfiguredIdentities(envMap, { provider } = {}) {
  const wanted = [
    { role: 'payer', name: envMap.PAYER_ENS, accountId: envMap.OPERATOR_ID },
    { role: 'worker', name: envMap.WORKER_ENS, accountId: envMap.WORKER_ID },
  ].filter((w) => w.name);
  const out = [];
  for (const w of wanted) {
    const ens = await resolveEnsIdentity(w.name, { provider });
    let alias = null;
    if (w.accountId) {
      try {
        alias = await fetchHederaEvmAlias(w.accountId);
      } catch {
        alias = null; // alias read is corroborating evidence, not the identity itself
      }
    }
    out.push(buildIdentityAttestation({ role: w.role, ens, hederaAccountId: w.accountId || null, hederaEvmAlias: alias }));
  }
  return out;
}
