---
name: kleros-skills
description: "Use when a request involves Kleros, decentralized justice, or decentralized dispute resolution. Applies to creating standalone Kleros V2 disputes on Arbitrum and submitting evidence to them, creating Kleros V1 disputes on Gnosis (xDAI fees; Sepolia for rehearsal) and submitting evidence to them, staking, committing, revealing, voting and justifying votes as a Kleros V1 juror on Gnosis or Sepolia, reading Kleros Foresight sessions and preparing predictions, redemptions, sessions and liquidity on Gnosis, interacting with Kleros Curate token-curated registries (Light Curate, Stake Curate / PGTCR, Scout), uploading dispute evidence or metadata to IPFS via the Kleros x402 gateway, submitting or challenging registry items, funding appeals, deploying new registries, and reading on-chain arbitration state. Covers PNK staking, juror selection, ERC-792 Arbitrable/Arbitrator interfaces, Kleros court hierarchy, and ecosystem tooling on Ethereum, Arbitrum, Gnosis, and Sepolia."
---

# Kleros Skills — The missing knowledge between AI agents and Kleros.

Kleros is a decentralized justice protocol. Disputes go to randomly-drawn jurors who stake PNK tokens, review evidence, and vote. Honest jurors earn rewards; dishonest ones lose their stake. The system handles everything from token-curated registries to escrow disputes to oracle verification.

Your training data probably covers the basics. These skills cover what you need to actually *do things* — submit evidence, interact with registries, upload artifacts, read on-chain state.

---

## Start Here

**Need to upload evidence or metadata?** Fetch [kleros-ipfs-upload/SKILL.md](kleros-ipfs-upload/SKILL.md). It's the only paid operation — $0.01 USDC per upload on Base mainnet.

**Working with Curate registries?** Fetch [kleros-curate/SKILL.md](kleros-curate/SKILL.md). Covers Light Curate, Stake Curate (PGTCR), and Scout registries.

**Creating a standalone V2 dispute, or submitting evidence to one?** Fetch [kleros-create-dispute/SKILL.md](kleros-create-dispute/SKILL.md). It validates the juror template, uploads its policy, checks the live deployment, reads the current fee, and prepares/simulates the transaction on Arbitrum One or Arbitrum Sepolia — then prepares the evidence transaction for that dispute. It prepares; the user's wallet signs.

**Creating a Kleros V1 dispute on Gnosis (or rehearsing on Sepolia), or submitting evidence to one?** Fetch [kleros-v1-create-dispute/SKILL.md](kleros-v1-create-dispute/SKILL.md). It validates the MetaEvidence, checks the live KlerosLiquid and ArbitrableProxy deployment, quotes the exact arbitration fee (xDAI on Gnosis), and prepares/simulates `createDispute` — then prepares the evidence transaction keyed by the evidence group read from the chain. It prepares; the user's wallet signs.

**Staking or voting as a Kleros V1 juror on Gnosis or Sepolia?** Fetch [kleros-v1-juror/SKILL.md](kleros-v1-juror/SKILL.md). It checks the deployment, then prepares and simulates getting the stake token, setting a stake, and committing, revealing or casting a vote, prepares an optional off-chain vote justification, and finds the seats a wallet was drawn in with their deadlines. Interaction only — it never says how to decide a case. It prepares; the juror's wallet signs.

**Carrying out a passed Snapshot vote, or checking a list submitted to a Kleros Governor (V1)?** Fetch [kleros-v1-governor/SKILL.md](kleros-v1-governor/SKILL.md). It reads the current session and its deadlines, decodes and simulates each call of a list, compares it with the votes, and prepares the transactions to submit, oppose, withdraw, close, execute, fund an appeal or claim it back. The user decides; the user's wallet signs.

**Predicting on Kleros Foresight, redeeming, or creating a session?** Fetch [kleros-foresight/SKILL.md](kleros-foresight/SKILL.md). It reads sessions and the market's estimates on Gnosis, turns the user's own numbers into one prediction that stops at their estimate, and simulates every transaction before showing it. It never suggests a number. It prepares; the user's wallet signs.

**Base URL:** `https://skills.kleros.io/<skill>/SKILL.md`

---

## Skills

### [Kleros IPFS Upload](kleros-ipfs-upload/SKILL.md)
Upload files to IPFS through the Kleros x402 payment gateway.
- Costs $0.01 USDC per upload on Base mainnet via EIP-3009 (gasless for the payer).
- For dispute evidence, meta-evidence JSON, court policies, Curate item metadata, juror justifications.
- Gateway: `POST https://kleros-ipfs-gateway.fly.dev/upload-to-ipfs` behind x402 paywall.
- Returns CIDs pinned to Filebase, indexed by Kleros's Graph Node.
- Do NOT use for generic IPFS uploads with no Kleros context — use Pinata or web3.storage instead.

### [Kleros Curate](kleros-curate/SKILL.md)
Operate Kleros Curate token-curated registries — submit, challenge, appeal, deploy.
- Light Curate (LightGeneralizedTCR): the standard registry type on Ethereum, Gnosis, Sepolia.
- Stake Curate (PermanentGTCR / PGTCR): permanent registries with ERC20 stake deposits.
- Scout registries: four production registries on Gnosis for token/address/tag/CDN verification.
- Derive policy and schema from on-chain MetaEvidence — never guess list fields or addresses.

### [Kleros Create Dispute](kleros-create-dispute/SKILL.md)
Create a standalone Kleros V2 dispute through DisputeResolver on Arbitrum One (production) or Arbitrum Sepolia (test), then prepare evidence for it. Prepares transactions; never signs.
- Draft and validate the juror-facing question, options, and policy.
- Upload the policy (and any evidence attachment) through the Kleros x402 IPFS skill.
- Verify the live deployment, court, and dispute kit before quoting.
- Read the current arbitration fee, prepare/simulate allowlisted calldata, and parse the dispute ID from the receipt.
- Prepare `EvidenceModule.submitEvidence` for that dispute, keyed by the evidence group read from the chain.
- Not for appeals, juror voting, or evidence on disputes created by other arbitrables (escrow, Curate, Reality.eth).

### [Kleros V1 Create Dispute](kleros-v1-create-dispute/SKILL.md)
Create a standalone Kleros V1 (KlerosLiquid) dispute through the deployed ArbitrableProxy on Gnosis (production, fee in xDAI) or Ethereum Sepolia (test), then prepare evidence for it. Prepares transactions; never signs.
- Draft and validate the MetaEvidence (single-select, 2 to 32 options) and upload it, with any policy file, through the Kleros x402 IPFS skill.
- Verify the live deployment before quoting: bytecode, `ArbitrableProxy.arbitrator()`, and the pinned xKlerosLiquid implementation on Gnosis.
- Guard the silent fallbacks (an unknown court becomes court 0, short extra data, zero ruling options) and require an odd juror count.
- Quote the exact `arbitrationCost` (any excess buys extra jurors and is never refunded), prepare/simulate `createDispute`, and read the dispute ID and evidence group from the receipt.
- Prepare `submitEvidence` with an uploaded evidence URI, keyed by the evidence group read from the chain (not the dispute ID).
- Ethereum mainnet: not enabled in this skill. Not for appeals, juror work, or evidence on disputes created by other arbitrables.

### [Kleros V1 Juror](kleros-v1-juror/SKILL.md)
Stake and vote as a Kleros V1 (KlerosLiquid) juror on Gnosis (production) or Ethereum Sepolia (test). Prepares and simulates transactions; never signs.
- Check the deployment: bytecode, pinned Gnosis KlerosLiquid and stPNK implementations, stake-token wiring.
- Get the stake token (wrap xPNK to stPNK on Gnosis, test-PNK faucet on Sepolia) and set a stake, showing the parent courts it also exposes and flagging the phase trap (outside the staking phase a change is only queued).
- Find the seats a wallet was drawn in from `Draw` events, with each dispute's required action and deadline.
- Commit with a fresh stored salt and reveal, or cast an open vote, on vote IDs derived from the chain; confirm every step from the receipt.
- Optionally justify a vote just before casting it: the helper builds the messages the juror's key signs and the request to Kleros's justification service; it never posts.
- Interaction only — never how to decide a case, what to vote, or how to weigh evidence. Not for V2 (Arbitrum) staking or voting, or appeal funding.

### [Kleros V1 Governor](kleros-v1-governor/SKILL.md)
Read the Kleros Governor (V1), the contract that carries out a DAO's passed Snapshot votes, and prepare its transactions. Covers the Kleros, Proof of Humanity and UBI governors on Ethereum, the Fork DAO governor on Gnosis, and a test governor on Ethereum Sepolia. Never signs.
- Show the current session: its deadlines, its lists, the deposit and what can be done now.
- Decode each call of a submitted list, simulate the list as the governor, flag calls that hand over control, and show the Snapshot votes to compare it with.
- Submit a list, or an empty one, after checking that an accepted vote backs each call. Oppose a wrong list with a different one.
- Withdraw a list, close a session, and execute an approved list with a gas limit that skips no call.
- Fund a list's appeal and claim the payment back after the case.
- Not for Governor V2, casting Snapshot votes, juror voting, or evidence.

### [Kleros Foresight](kleros-foresight/SKILL.md)
Use Kleros Foresight, the prediction markets that show what people expect from each option before a decision is made. Gnosis only. Prepares and simulates transactions; never signs.
- Read sessions: the question, its items, the market's estimate for each, dates and results. Test sessions are marked.
- Predict from the user's own estimates, for one item, several, a CSV or several sessions. Each trade stops at the estimate.
- Check positions, change a prediction, merge or split tokens, move money in and out of the trade wallet, use Foresight Credits.
- Record a final answer on the markets and redeem the winnings.
- Create a session or a group from a checked draft, then add and remove its liquidity.
- Approval covers the exact transactions: if the market or a balance moved, the helper asks for a new review.
- Not for forecasts or trading advice, other prediction markets, or answering Reality.eth questions.

---

## What to Fetch by Task

| I'm doing... | Fetch these skills |
|---|---|
| Uploading dispute evidence or metadata | `kleros-ipfs-upload/` |
| Creating a standalone Kleros V2 dispute | `kleros-create-dispute/`, `kleros-ipfs-upload/` |
| Submitting evidence to a Kleros V2 dispute created through DisputeResolver | `kleros-create-dispute/`, `kleros-ipfs-upload/` (attachment) |
| Creating a Kleros V1 dispute on Gnosis (xDAI fee) or rehearsing on Sepolia | `kleros-v1-create-dispute/`, `kleros-ipfs-upload/` |
| Submitting evidence to a Kleros V1 dispute created through ArbitrableProxy | `kleros-v1-create-dispute/`, `kleros-ipfs-upload/` (evidence JSON + attachment) |
| Staking, committing, revealing, voting or justifying a vote as a Kleros V1 juror (Gnosis, Sepolia) | `kleros-v1-juror/` |
| Checking, submitting, opposing, closing or executing lists of a DAO's Kleros Governor (V1) | `kleros-v1-governor/` |
| Reading, predicting on or redeeming from a Kleros Foresight session | `kleros-foresight/` |
| Creating a Foresight session or group, or managing its liquidity | `kleros-foresight/`, `kleros-ipfs-upload/` (images + display document) |
| Submitting items to a Curate registry | `kleros-curate/`, `kleros-ipfs-upload/` |
| Challenging or appealing a registry submission | `kleros-curate/` |
| Deploying a new Curate registry | `kleros-curate/` |
| Monitoring Scout registries on Gnosis | `kleros-curate/` |
| Rehearsing a dispute on testnet | `kleros-create-dispute/` (V2, Arbitrum Sepolia), `kleros-v1-create-dispute/` (V1, Sepolia) |
| Building a Kleros integration | `kleros-create-dispute/`, `kleros-v1-create-dispute/`, `kleros-ipfs-upload/`, `kleros-curate/` |

---

## Feedback

**Something broken or confusing in this skill?** Report it: fetch [feedback/SKILL.md](feedback/SKILL.md) — helps maintainers fix what agents silently trip over.

---

<!-- END KLEROS SKILLS -->
