// Unit tests for lib/ens.js — network access is mocked; the live mainnet
// resolution is proven separately by scripts/ens-demo.js (see
// ENS-INTEGRATION-REPORT.md at the parent directory level).
// Run: npm run test:ens   (node --test lib/ens.test.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveEnsIdentity,
  lookupEnsName,
  buildIdentityAttestation,
  resolveConfiguredIdentities,
  createMainnetProvider,
} from './ens.js';

const ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const RESOLVER = '0x231b0Ee14048e9dCcD1d247744d114a4EB5E8E63';

function mockProvider(overrides = {}) {
  return {
    resolveName: async () => ADDR,
    getResolver: async () => ({ address: RESOLVER }),
    getBlockNumber: async () => 26558157,
    getBlock: async () => ({ timestamp: 1764800000 }),
    lookupAddress: async () => 'vitalik.eth',
    ...overrides,
  };
}

test('forward resolution returns address, resolver and chain evidence', async () => {
  const r = await resolveEnsIdentity('vitalik.eth', { provider: mockProvider() });
  assert.equal(r.address, ADDR);
  assert.equal(r.resolver, RESOLVER);
  assert.equal(r.blockNumber, 26558157);
  assert.ok(r.blockTimestamp.startsWith('2025-'));
  assert.equal(r.network, 'mainnet');
  assert.equal(r.chainId, 1);
});

test('reverse check flags a matching primary name', async () => {
  const r = await resolveEnsIdentity('vitalik.eth', { provider: mockProvider() });
  assert.equal(r.reverseName, 'vitalik.eth');
  assert.equal(r.reverseMatches, true);
});

test('reverse mismatch is reported, not hidden', async () => {
  const r = await resolveEnsIdentity('vitalik.eth', {
    provider: mockProvider({ lookupAddress: async () => 'someone-else.eth' }),
  });
  assert.equal(r.reverseMatches, false);
});

test('unresolvable name throws', async () => {
  await assert.rejects(
    () => resolveEnsIdentity('nope.eth', { provider: mockProvider({ resolveName: async () => null }) }),
    /did not resolve/,
  );
});

test('name without a dot is rejected before any network call', async () => {
  await assert.rejects(() => resolveEnsIdentity('vitalik', { provider: mockProvider() }), /invalid ENS name/);
});

test('lookupEnsName validates the address', async () => {
  await assert.rejects(() => lookupEnsName('not-an-address', { provider: mockProvider() }), /invalid EVM address/);
  assert.equal(await lookupEnsName(ADDR, { provider: mockProvider() }), 'vitalik.eth');
});

test('attestation: same key on both chains -> controlsHederaAccount true', () => {
  const a = buildIdentityAttestation({
    role: 'payer',
    ens: { name: 'payer.eth', address: ADDR, resolver: RESOLVER, reverseName: 'payer.eth', reverseMatches: true, network: 'mainnet', chainId: 1, blockNumber: 1, blockTimestamp: null, resolvedAt: 't' },
    hederaAccountId: '0.0.11632445',
    hederaEvmAlias: ADDR.toLowerCase(),
  });
  assert.equal(a.correspondence.sameAddressSpace, true);
  assert.equal(a.correspondence.controlsHederaAccount, true);
});

test('attestation: third-party name -> controlsHederaAccount honestly false', () => {
  const a = buildIdentityAttestation({
    role: 'payer',
    ens: { name: 'vitalik.eth', address: ADDR, resolver: RESOLVER, reverseName: 'vitalik.eth', reverseMatches: true, network: 'mainnet', chainId: 1, blockNumber: 1, blockTimestamp: null, resolvedAt: 't' },
    hederaAccountId: '0.0.11632445',
    hederaEvmAlias: '0x0000000000000000000000000000000001163245',
  });
  assert.equal(a.correspondence.sameAddressSpace, true);
  assert.equal(a.correspondence.controlsHederaAccount, false);
});

test('configured identities: unset names are skipped, set names resolve', async () => {
  const none = await resolveConfiguredIdentities({}, { provider: mockProvider() });
  assert.deepEqual(none, []);
  const some = await resolveConfiguredIdentities(
    { PAYER_ENS: 'vitalik.eth', OPERATOR_ID: '0.0.11632445' },
    { provider: mockProvider() },
  );
  // Mirror Node alias read will fail under test (no stub) and is tolerated.
  assert.equal(some.length, 1);
  assert.equal(some[0].role, 'payer');
  assert.equal(some[0].ens.address, ADDR);
});

test('provider factory falls back to the next RPC when the first is down', async () => {
  const factory = (url) => ({
    getBlockNumber: async () => {
      if (url.includes('down')) throw new Error('boom');
      return 42;
    },
  });
  const { provider, rpcUrl, blockNumber } = await createMainnetProvider({
    rpcUrls: ['https://down.example', 'https://up.example'],
    providerFactory: factory,
  });
  assert.equal(rpcUrl, 'https://up.example');
  assert.equal(blockNumber, 42);
  assert.ok(provider);
});
