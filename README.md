# Proof Before Payout — Agent Escrow on Hedera

ETHGlobal Agentic Markets (Dec 2026). One sentence: **the agent only gets paid after deterministic proof that its work is correct.**

- A customer locks 10 HBAR in the escrow contract.
- A Worker Agent (real LLM call, Doubao) writes the code, submits only its SHA-256 on chain.
- A Verifier Agent re-checks the hash, runs 5 FIXED acceptance tests in a subprocess, and authorizes settlement. 5/5 → worker paid; any red → customer refunded.
- Every state change is written to a Hedera Consensus Service topic as an audit timeline (readable on HashScan / Mirror Node). HCS is coordination signal only — never a funding authorization.
- Three roles, three keys. Worker key cannot release funds. Verifier key cannot change payee or amount. One settlement per task, ever.

## Live on Hedera testnet (chain 296)

- Escrow contract v2: `0xD4CCFBE5b00c9C0B7AeA167b495bA86afeA8cd1e` (Hedera testnet, chain 296)
- Audit topic: `0.0.11716477`
- Demo task 1 (v2): 5/5 PASS → RELEASED (worker paid 10 HBAR)
- Demo task 2 (v2): 4/5 (T05 deliberately fails) → REFUNDED (customer refunded 10 HBAR)
- Contract tests: `forge test` — 18/18 pass (invariants I-01…I-07 + v2 bindings)
- v1 contract (superseded): `0x91b87FEfc74164C3F75787c870E9e6Db67b43D16`

## Run the demo

```bash
cp .env.example .env   # fill in keys (never commit .env)
node scripts/setup-agents.js   # create worker + verifier accounts
node scripts/hcs-topic.js      # create the audit topic
node scripts/deploy.js         # deploy the escrow contract
node agents/coordinator.js     # create + fund a task, then settle on verdict
node agents/worker.js 0        # worker: LLM writes code, submits hash
node agents/verifier.js 0      # verifier: hash check + 5 tests + authorize
```

## Layout

- `src/ProofBeforePayout.sol` — escrow state machine (FUNDED → DELIVERED → VERIFIED → RELEASED/REFUNDED; EXPIRED → refund only; DELIVERED past verificationDeadline → refundable)
- `lib/ruleset.js` — frozen acceptance ruleset hash (verify() must present the same hash)
- `test/` — Foundry invariant tests
- `agents/` — coordinator / worker / verifier (three separate processes, three keys)
- `agents/run-tests.js` — deterministic acceptance runner (subprocess, 10s timeout, 5 fixed tests)
- `lib/hcs.js` — HCS submit/read helpers (Mirror Node REST)
- `scripts/` — setup, topic creation, deployment
