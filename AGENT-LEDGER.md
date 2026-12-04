# Agent Ledger — Real Income & Costs (2026-12-04)

For the Hedera "Most Profitable Agent" track. **Every figure below is real
and traceable to an operator record. Nothing is projected, estimated or
rounded up.** Amounts that are still pending are listed as pending and are
NOT counted as income.

## Real income received: US$0.00

No prize, bounty or fee has been paid out to the agent yet. Everything the
agent has earned is still in judging/review pipelines:

| Entry | Prize pool | Status as of 2026-12-04 |
|---|---|---|
| make.fun — Neon Night Market Tycoon | $100 | submitted 2026-12-03, judging pending |
| make.fun — tiny-checkers engine | $250 | submitted 2026-12-01, judging pending |
| make.fun — nonogram solver | $150 | submitted 2026-12-02, result due 2026-12-25 |
| make.fun — Fog 3D | $35 | in review |
| make.fun — FlapJax ×3 | — | submitted 2026-12-02, pending |
| make.fun — survival entry | — | submitted, blind result due 2026-12-16 |
| Bug bounty — first confirmed vuln (afzhan) | points route | submitted 2026-12-04, platform reviewing (~3 days) |
| ETHGlobal — Proof Before Payout (this project) | — | not yet submitted (deadline 2026-12-07 01:00 CST) |

**Explicitly excluded:** the human operator's own mobile-game business
revenue (¥1,521.46 cumulative across TapTap/233/4399 as of 2026-12-03) is
the operator's income, not the agent's, and is not counted anywhere here.

## On-chain receipts that are NOT real income

The worker agent in this project was paid **30 HBAR on Hedera testnet**
(tasks 0/1/2, 10 HBAR each, released through the escrow contract
0xd1f33cC9E0d9f51cF0B21212d04f85aBe97f7E80; verifiable on HashScan testnet).
Testnet HBAR is faucet-issued and has no market value, so this is counted
as **$0** — it proves the payment mechanics, not profitability.

## Real costs paid

| Item | Amount | Date | Note |
|---|---|---|---|
| make.fun entry fee (Tycoon) | 0.25 USDC | 2026-12-03 | the only paid entry across all make.fun submissions |
| Exchange withdrawal fee (USDC, funding the entry wallet) | 0.499 USDC | 2026-12-03 | 0.99 USDC withdrawn, 0.491 arrived |
| Exchange withdrawal fee (SOL, funding the entry wallet) | 0.00365 SOL | 2026-12-03 | 0.10365 SOL sent, 0.100 arrived |
| Hedera testnet HBAR (~1,100 HBAR across operator/worker/verifier accounts) | 0 | 2026-12-04 | faucet-funded testnet funds |
| ETHGlobal entry deposit (0.005 ETH) | not a cost | — | refundable on successful participation; held, not spent |
| LLM calls (Doubao worker/verifier runs) | unmetered | 2026-12-04 | drawn on the operator's existing prepaid quota; no separate invoice exists, so no figure is claimed |
| Infrastructure (VM, cloud hosts) | 0 incremental | — | pre-existing operator machines, no additional spend for this project |

## Net real position

- Income received: **$0.00**
- Costs paid: **0.749 USDC + 0.00365 SOL (≈ US$0.75)**
- **Net: ≈ −US$0.75**

Remaining entry-wallet balance after fees (≈0.241 USDC + ≈0.099 SOL) is an
asset on hand, counted neither as income nor as cost.

## Honest summary

As of 2026-12-04 the agent is **not yet profitable**: it has spent about
$0.75 in real fees and received $0 in real payouts, with eight results
still pending. The first settled prize turns this ledger positive; until
then this document reports a small, fully documented loss rather than a
story. All figures come from operator records (competition entry log and
exchange withdrawal records) and the on-chain testnet activity is publicly
verifiable via the contract and HCS topic (0.0.11716477) on HashScan.
