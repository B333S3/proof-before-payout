# Proof Before Payout — Agent Escrow on Hedera

ETHGlobal Agentic Markets (Dec 2026). One sentence: **the agent only gets paid after deterministic proof that its work is correct.**

- A customer locks 10 HBAR in the escrow contract.
- A Worker Agent (real LLM call) writes the code and submits only its SHA-256 on chain.
- A Verifier Agent re-checks the hash, runs 5 FIXED acceptance tests in a subprocess, and authorizes settlement. The contract itself re-derives three sampled outputs on chain, so settlement is not purely "trust the verifier's boolean". 5/5 → worker paid; any red → customer refunded.
- A failed first attempt grants the worker exactly **one self-repair round** (RETRYABLE): it reads the failing tests, rewrites, resubmits, and the second verdict is final.
- Every state change is written to a Hedera Consensus Service topic as an audit timeline (readable on HashScan / Mirror Node). HCS is an audit trail only — never a funding authorization.
- Party identities are anchored off chain with **ENS**: before a task is created, configured ENS names are resolved on Ethereum mainnet (forward + reverse, with block evidence) and the attestation is bound into the same audit topic — see the ENS section below.
- Three roles, three keys. Worker key cannot release funds. Verifier key cannot change payee or amount. One settlement per task, ever.

## Live on Hedera testnet (chain 296) — v3.1

- **Escrow contract v3.1:** `0xd1f33cC9E0d9f51cF0B21212d04f85aBe97f7E80`
  HashScan: https://hashscan.io/testnet/contract/0xd1f33cC9E0d9f51cF0B21212d04f85aBe97f7E80
- **HCS audit topic:** `0.0.11716477`
  HashScan: https://hashscan.io/testnet/topic/0.0.11716477
- Operator account: `0.0.11632445` (testnet)
- Contract tests: the deployed v3.1 suite is **25/25 pass** (invariants I-01…I-07, retry rules, reentrancy); the current `main` source, including the payout hardening below, is **31/31 pass**

### The three demo scenarios — all executed end-to-end on testnet

| Task | Story | Outcome |
|---|---|---|
| 0 | Worker submits, verifier 5/5 PASS | **RELEASED** — worker received 10 HBAR |
| 1 | First attempt fails T05 → worker self-repairs → second attempt 5/5 | **RELEASED** — worker received 10 HBAR |
| 3 | Both attempts fail | **REFUNDED** — 10 HBAR returned to customer |

Every step (TASK_CREATED / ARTIFACT_SUBMITTED / VERIFICATION_COMPLETED / SETTLEMENT_CONFIRMED) is in the HCS topic above, in consensus order.

### Payout hardening (v3.2) — merged into `main`

Settlement is push-first. If a payee's receive hook reverts, a v3.1 settlement would revert with it and lock the escrow. The hardened version parks the amount in `pendingWithdrawals` instead — the verdict stays final, the payee pulls the funds later via `withdraw()`. Adds 6 tests (PF-01…PF-05); full suite **31/31 pass**. Developed on the `p2-pull-fallback` branch and now merged into `main`; the deployed testnet contract remains v3.1, the hardened version was not redeployed.

## ENS identity layer (off-chain, Ethereum mainnet)

Hedera identifies the escrow parties by EVM address; an address alone is not a human identity. The identity layer (`lib/ens.js`, ethers — already a project dependency, no new framework) closes that gap **before any money moves**:

- If `PAYER_ENS` / `WORKER_ENS` are configured, the coordinator resolves each name on **Ethereum mainnet** (public RPC, multi-endpoint fallback) to the EVM address it controls, fetches the resolver contract and the block height/timestamp as evidence, and reverse-checks that the address's primary name points back at the same name.
- The resulting attestation binds the ENS identity to the party's Hedera account: the account's EVM alias is read from Mirror Node, and the record states explicitly whether the same key controls both (`correspondence.controlsHederaAccount`). A third-party name is recorded as exactly that — never dressed up as account control.
- Attestations are written into the audit trail two ways: embedded as the `identity` field of the `TASK_CREATED` HCS event, and as standalone `IDENTITY_RESOLVED` events on the same topic. A configured name that fails to resolve **aborts task creation** — the identity check fails closed.

**Live evidence (2026-12-04):** `node scripts/ens-demo.js vitalik.eth` resolved `vitalik.eth` → `0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045` (resolver `0x394D8EB4a4fDF599384DeAb25F31d111d755c398`, mainnet block 26,558,192, reverse check matched) and posted the attestation to the audit topic as sequence **39** — read it back on HashScan / Mirror Node like any other event. The local copy is `artifacts/ens-audit-log.jsonl`.

**What ENS does not do here:** resolution is read-only and off-chain. It moves no money, authorizes no settlement, and the escrow contract never sees ENS names — it keeps settling purely on EVM addresses and verifier verdicts. ENS is identity evidence in the audit trail, the same evidentiary status as HCS itself.

### Earlier versions (superseded, still on testnet)

- v2: `0xD4CCFBE5b00c9C0B7AeA167b495bA86afeA8cd1e` — timeout refunds, hash-bound verdicts, 18/18 tests
- v1: `0x91b87FEfc74164C3F75787c870E9e6Db67b43D16` — first end-to-end proof, 10/10 tests

## Run it

Contract tests (no keys needed):

```bash
forge test
```

Live demo on Hedera testnet:

```bash
cp .env.example .env   # fill in keys (never commit .env)
node scripts/setup-agents.js   # create worker + verifier accounts
node scripts/hcs-topic.js      # create the audit topic
node scripts/deploy.js         # deploy the escrow contract
node agents/coordinator.js     # create + fund a task, then settle on verdict
node agents/worker.js 0        # worker: LLM writes code, submits hash
node agents/verifier.js 0      # verifier: hash check + 5 tests + authorize
```

ENS identity layer (mainnet, read-only, no keys needed):

```bash
node scripts/ens-demo.js vitalik.eth   # resolve a name, post IDENTITY_RESOLVED to the audit topic
npm run test:ens                       # unit tests (mocked provider)
```

## Layout

- `src/ProofBeforePayout.sol` — escrow state machine (FUNDED → DELIVERED → VERIFIED → RELEASED/REFUNDED; RETRYABLE for the one self-repair round; EXPIRED → refund only)
- `lib/ruleset.js` — frozen acceptance ruleset; the canonical result JSON binds taskId, attempt, artifact and ruleset hashes
- `lib/hcs.js` — HCS submit/read helpers (Mirror Node REST, chunk reassembly)
- `lib/ens.js` — ENS identity resolution (Ethereum mainnet forward/reverse lookup, Hedera EVM-alias binding, identity attestations); `lib/ens.test.js` — its unit tests (mocked provider)
- `test/` — Foundry invariant tests (`ProofBeforePayout.t.sol`, `Retry.t.sol`, `Reentrancy.t.sol`, `PullFallback.t.sol`)
- `agents/` — coordinator / worker / verifier (three separate processes, three keys)
- `agents/run-tests.js` — deterministic acceptance runner (subprocess, 10s timeout, 5 fixed tests)
- `scripts/` — account setup, topic creation, deployment; `scripts/ens-demo.js` — live ENS resolution evidence run (posts `IDENTITY_RESOLVED` to the audit topic, appends `artifacts/ens-audit-log.jsonl`)

## What this does not claim

The verifier is an authorized component, not a trustless oracle: it is bound to the exact artifact hash, the frozen ruleset hash, the attempt number and an on-chain sampled-output check, but it is still the party that runs the full test suite off chain. The protocol makes its verdict **accountable and auditable**, and makes the money move **only** on that verdict.
