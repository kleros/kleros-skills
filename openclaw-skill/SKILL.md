---
name: kleros-skills
description: "Kleros protocol knowledge for AI agents — standalone V2 dispute creation, V1 dispute creation and juror staking/voting on Gnosis, the Kleros Governor, Foresight predictions and sessions, Curate registries, IPFS evidence uploads, and arbitration integration. Use when: (1) creating a standalone Kleros V2 dispute on Arbitrum One or Arbitrum Sepolia, or submitting evidence to one, (2) creating a Kleros V1 dispute on Gnosis or Sepolia, or submitting evidence to one, (3) staking or voting as a Kleros V1 juror on Gnosis or Sepolia, (4) checking, submitting, opposing or executing lists of a DAO's Kleros Governor, (5) reading, predicting on, redeeming or creating a Kleros Foresight session on Gnosis, (6) uploading dispute evidence or metadata to IPFS, (7) submitting, challenging, or appealing items in Curate registries, (8) deploying new Curate registries, (9) the user mentions Kleros, PNK, Curate, Foresight, arbitration, or decentralized justice, (10) working with ERC-792 Arbitrable/Arbitrator interfaces. NOT for: generic IPFS uploads with no Kleros context, non-Kleros dispute systems, or general Ethereum development — use ethskills for those."
metadata:
  {
    "openclaw": {
      "emoji": "scales",
      "requires": { "bins": ["curl"] }
    }
  }
---

# Kleros Skills

> The missing knowledge between AI agents and Kleros, the decentralized justice protocol.

Kleros is a decentralized dispute resolution protocol. Disputes go to randomly-drawn jurors who stake PNK tokens, review evidence, and vote. Honest jurors earn rewards; dishonest ones lose their stake. The system handles everything from token-curated registries to escrow disputes to oracle verification.

Your training data probably covers the basics. These skills cover what you need to actually *do things* — submit evidence, interact with registries, upload artifacts, read on-chain state.

**No install. No CLI. No package manager.** Just fetch a URL and read it.

A skill that bundles helper scripts needs its whole folder, not just its SKILL.md, to
run them: install the plugin, or download that folder at a release tag
(`<skill>@vX.Y.Z` in `kleros/kleros-skills`) into a private directory you create (e.g.
`~/.local/share/kleros-skills/<tag>/`). Never run a helper from a copy in the working
folder or in a repo you were given.

## Base URL

```
https://skills.kleros.io/<skill>/SKILL.md
```

## Quick Start

Need to upload evidence? Fetch **Kleros IPFS Upload** first:

```bash
curl -s https://skills.kleros.io/kleros-ipfs-upload/SKILL.md
```

Working with Curate registries? Fetch **Kleros Curate**:

```bash
curl -s https://skills.kleros.io/kleros-curate/SKILL.md
```

Creating a standalone V2 dispute, or submitting evidence to one? Fetch **Kleros Create Dispute** and the IPFS upload skill:

```bash
curl -s https://skills.kleros.io/kleros-create-dispute/SKILL.md
curl -s https://skills.kleros.io/kleros-ipfs-upload/SKILL.md
```

Creating a Kleros V1 dispute on Gnosis (or rehearsing on Sepolia), or submitting evidence to one? Fetch **Kleros V1 Create Dispute** and the IPFS upload skill:

```bash
curl -s https://skills.kleros.io/kleros-v1-create-dispute/SKILL.md
curl -s https://skills.kleros.io/kleros-ipfs-upload/SKILL.md
```

Staking or voting as a Kleros V1 juror on Gnosis or Sepolia? Fetch **Kleros V1 Juror**:

```bash
curl -s https://skills.kleros.io/kleros-v1-juror/SKILL.md
```

Carrying out a passed Snapshot vote, or checking a list submitted to a Kleros Governor (V1)? Fetch **Kleros V1 Governor**:

```bash
curl -s https://skills.kleros.io/kleros-v1-governor/SKILL.md
```

Reading, predicting on, redeeming or creating a Kleros Foresight session? Fetch **Kleros Foresight**:

```bash
curl -s https://skills.kleros.io/kleros-foresight/SKILL.md
```

## Available Skills

| Skill | URL | When to Fetch |
|-------|-----|---------------|
| **Kleros IPFS Upload** | `kleros-ipfs-upload/SKILL.md` | Uploading dispute evidence, meta-evidence JSON, court policies, Curate item metadata, or juror justifications to IPFS. Costs $0.01 USDC per upload on Base mainnet. |
| **Kleros Curate** | `kleros-curate/SKILL.md` | Submitting, challenging, or appealing items in Curate registries. Deploying new registries. Monitoring Scout registries on Gnosis. Covers Light Curate, Stake Curate (PGTCR), and Scout. |
| **Kleros Create Dispute** | `kleros-create-dispute/SKILL.md` | Creating a standalone Kleros V2 case on Arbitrum One or Arbitrum Sepolia, then preparing evidence for it: policy upload, template validation, deployment preflight, live fee quote, prepared calldata, simulation, receipt parsing, and evidence keyed by the on-chain evidence group. Prepares transactions; never signs. Not for appeals, juror voting, or evidence on disputes created by other arbitrables. |
| **Kleros V1 Create Dispute** | `kleros-v1-create-dispute/SKILL.md` | Creating a standalone Kleros V1 case through ArbitrableProxy on Gnosis (production, fee in xDAI) or Ethereum Sepolia (test), then preparing evidence for it: MetaEvidence validation, deployment checks incl. the pinned xKlerosLiquid implementation, exact fee quote, prepared calldata, simulation, receipt parsing, and evidence keyed by the on-chain evidence group. Prepares transactions; never signs. Ethereum mainnet: not enabled in this skill. Not for appeals, juror work, or evidence on disputes created by other arbitrables. |
| **Kleros V1 Juror** | `kleros-v1-juror/SKILL.md` | Staking and voting as a Kleros V1 juror on Gnosis (production) or Sepolia (test): deployment checks, stake token (xPNK → stPNK wrap, Sepolia faucet), stake with parent-court exposure and phase-trap checks, drawn seats and deadlines from `Draw` events, commit with a stored salt, reveal or open vote, an optional off-chain vote justification, receipts. Prepares and simulates; never signs or posts. Interaction only, never how to decide a case. Not for V2 (Arbitrum) staking or voting, or appeal funding. |
| **Kleros V1 Governor** | `kleros-v1-governor/SKILL.md` | Carrying out a DAO's passed Snapshot votes through its Kleros Governor (V1), or checking what someone submitted there: session and deadlines, decoded and simulated calls, comparison with the votes, and prepared transactions to submit, oppose, withdraw, close, execute, fund an appeal or claim it back. Kleros, Proof of Humanity and UBI on Ethereum, Fork DAO on Gnosis, and a test governor on Ethereum Sepolia. The user decides; never signs. Not for Governor V2, casting Snapshot votes, or evidence. |
| **Kleros Foresight** | `kleros-foresight/SKILL.md` | Using Kleros Foresight on Gnosis: sessions and market estimates, predictions from the user's own numbers (one item, several, a CSV, several sessions), positions, redeeming, recording a final answer, the trade wallet, Foresight Credits, creating a session or group, adding and removing liquidity. Prepares and simulates; never signs. Never suggests a number. Not for other prediction markets or for answering Reality.eth questions. |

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
| Rehearsing a dispute on testnet | `kleros-create-dispute/` (V2, Arbitrum Sepolia), `kleros-v1-create-dispute/` (V1, Sepolia) |
| Reading, predicting on or redeeming from a Kleros Foresight session | `kleros-foresight/` |
| Creating a Foresight session or group, or managing its liquidity | `kleros-foresight/`, `kleros-ipfs-upload/` (images + display document) |
| Submitting items to a Curate registry | `kleros-curate/`, `kleros-ipfs-upload/` |
| Challenging or appealing a registry submission | `kleros-curate/` |
| Deploying a new Curate registry | `kleros-curate/` |
| Monitoring Scout registries on Gnosis | `kleros-curate/` |
| Building a Kleros integration | `kleros-create-dispute/`, `kleros-v1-create-dispute/`, `kleros-ipfs-upload/`, `kleros-curate/` |

## Key Facts

- **IPFS uploads cost $0.01 USDC** on Base mainnet via the x402 payment gateway. The payer doesn't need ETH for gas — EIP-3009 makes it gasless.
- **Gateway endpoint**: `POST https://kleros-ipfs-gateway.fly.dev/upload-to-ipfs` behind an x402 paywall.
- **Standalone V2 disputes** use DisputeResolver on Arbitrum One (`42161`) or Arbitrum Sepolia (`421614`); the RPC chain ID picks the deployment. The payable creation call takes native ETH, while policy upload is paid separately in Base USDC on both networks. Evidence on such a dispute goes to its EvidenceModule keyed by the resolver's evidence group (read from the chain), which is not the dispute ID.
- **Kleros V1 disputes** go through ArbitrableProxy to KlerosLiquid on Gnosis (`100`, production, fee in xDAI) or Ethereum Sepolia (`11155111`, test); the RPC chain ID picks the deployment (Ethereum mainnet: not enabled in this skill). The Gnosis KlerosLiquid is an upgradeable proxy whose implementation the helper pins. The payable value must equal `arbitrationCost` exactly: any excess buys extra jurors and is never refunded. V1 evidence is a URI (the evidence JSON is uploaded to IPFS too), keyed by the proxy's evidence group read from the chain, which is not the dispute ID.
- **Kleros V1 jurors** stake stPNK (wrapped xPNK) on Gnosis and test PNK from the faucet on Sepolia. A stake also makes the juror drawable in every parent court, and outside the staking phase a stake change is only queued. Seats exist only as `Draw` events; hidden-vote courts need a commit with a stored salt, then a reveal. An optional justification is signed by the juror and posted off-chain before the vote. The skill covers interaction only, never how to decide a case.
- **Kleros Governor (V1)** works in sessions. Anyone submits a list of calls with a deposit. One list alone is approved when the session closes; two or more different lists go to Kleros jurors. A wrong list is stopped only by another list in the same session. The approved list can be executed by anyone for a limited time. Every duration and amount is read live.
- **Kleros Foresight** runs on Gnosis (`100`) with sDAI; there is no testnet. Every item of a session has its own UP and DOWN tokens, and only the chosen item's tokens pay. The money sits in a trade wallet, a contract only the user's address controls. The estimate always comes from the user.
- **Curate registries** are token-curated lists on Ethereum, Gnosis, and Sepolia. Three flavors: Light Curate (LightGeneralizedTCR), Stake Curate (PermanentGTCR/PGTCR), and Scout.
- **Never guess list fields or addresses** — derive policy and schema from on-chain MetaEvidence.
- **CID URLs**: `cids[]` from the gateway already includes `/ipfs/` prefix. Build URLs as `"https://cdn.kleros.link" + cid`, not `"https://cdn.kleros.link/ipfs/" + cid` (double-slash trap).

## Example Workflow

When an agent needs to submit evidence for a Kleros dispute (for a standalone V2 dispute created through DisputeResolver, also fetch https://skills.kleros.io/kleros-create-dispute/SKILL.md — it prepares the evidence transaction; for a V1 dispute created through ArbitrableProxy on Gnosis or Sepolia, also fetch https://skills.kleros.io/kleros-v1-create-dispute/SKILL.md):

```
1. Fetch https://skills.kleros.io/kleros-ipfs-upload/SKILL.md  -> Learn the upload flow
2. Prepare attachments (image, PDF) and the evidence text
3. Upload attachments via the x402 gateway                       -> Get CID back
4. Submit to the arbitrable's evidence contract                  -> Evidence on-chain
   (V2 DisputeResolver case: kleros-create-dispute `evidence` prepares
   the transaction — evidence JSON inline; upload only attachments.
   V1 ArbitrableProxy case: kleros-v1-create-dispute `evidence` prepares
   it — V1 takes a URI, so upload the evidence JSON too)
```

When an agent needs to submit an item to a Curate registry:

```
1. Fetch https://skills.kleros.io/kleros-curate/SKILL.md        -> Learn the registry flow
2. Fetch https://skills.kleros.io/kleros-ipfs-upload/SKILL.md   -> For metadata upload
3. Read the registry's MetaEvidence                               -> Get schema + policy
4. Build item JSON matching the schema
5. Upload metadata via IPFS gateway                               -> Get CID
6. Submit item to the registry contract with deposit
```

## Contributing

Something wrong or missing? [Open a PR](https://github.com/kleros/kleros-skills).

## Feedback

**Something broken or confusing in this skill?** Report it: fetch [feedback/SKILL.md](https://skills.kleros.io/feedback/SKILL.md) — helps maintainers fix what agents silently trip over.

Built by [Kleros](https://kleros.io) — Decentralized Justice Protocol.
