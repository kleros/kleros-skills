---
name: kleros-create-dispute
description: "Creates a standalone Kleros V2 dispute (arbitration case) through the deployed DisputeResolver on Arbitrum One or Arbitrum Sepolia, then prepares evidence for it, via a bundled helper that validates, prices and prepares (never signs) the transactions the user's wallet sends. Use when the user wants to open, draft, price, rehearse on testnet, or submit a new Kleros dispute with ruling options and a policy, take a case to Kleros, file evidence on a case created this way, or recover a dispute ID from a creation transaction. Also use on DisputeResolver, createDisputeForTemplate, arbitrationCost or dispute template, even if Kleros V2 is not named. Do NOT use for Kleros V1 disputes on Gnosis or Sepolia (use kleros-v1-create-dispute), appeals, juror voting, Curate registries, escrow disputes, or evidence on disputes created by other arbitrables; route file uploads to kleros-ipfs-upload and Curate to kleros-curate."
---

# Create a Kleros V2 dispute

Create one self-contained dispute through Kleros V2's `DisputeResolver`. Draft the
juror-facing language with the user; use the bundled helper for every address,
fee, ID, encoding, check, simulation, and receipt.

## When NOT to use

- Appeals, juror voting, rulings or evidence on disputes created by another
  arbitrable (escrow, Curate, Reality.eth…) — the helper only handles cases it created.
- Curate registries → `kleros-curate`. Paying for an IPFS upload → `kleros-ipfs-upload`.
- Kleros V1 disputes on Gnosis or Ethereum Sepolia → `kleros-v1-create-dispute`; V1 juror
  staking or voting → `kleros-v1-juror`.
- Any call other than `createDisputeForTemplate` / `submitEvidence` on the two deployments below.

## Networks

| Network | Chain | Kleros Core | DisputeResolver | EvidenceModule | App |
|---|---|---|---|---|---|
| Arbitrum One (production) | `42161` | `0x991d2df165670b9cac3B022f4B68D65b664222ea` | `0xb5526D022962A1fFf6eD32C93e8b714c901F4323` | `0x48e052B4A6dC4F30e90930F1CeaAFd83b3981EB3` | https://v2.kleros.builders |
| Arbitrum Sepolia (test) | `421614` | `0xE8442307d36e9bf6aB27F1A009F95CE8E11C3479` | `0xed31bEE8b1F7cE89E93033C0d3B2ccF4cEb27652` | `0xA88A9a25cE7f1d8b3941dA3b322Ba91D009E1397` | https://v2-testnet.kleros.builders |

The RPC's chain ID selects the network and is authoritative; `--network arbitrum`
or `--network arbitrumSepolia` is an optional assertion the helper checks against
it. `validate` has no RPC, so it requires `--network` — there is no default. A real
ruling only exists on Arbitrum One — rehearse on Arbitrum Sepolia, where the
arbitration fee is negligible, before spending mainnet ETH.

## Flow

Copy this checklist and tick it off as you go:

```
Dispute progress:
- [ ] 1. Case JSON drafted (references/case-format.md); ambiguities resolved with the user
- [ ] 2. Policy uploaded once (operation=meta-evidence, approved price) → /ipfs/<CID> in policyURI
- [ ] 3. validate passes (fix → re-run until ok:true)
- [ ] 4. preflight --human shown verbatim; user explicitly approved
- [ ] 5. preflight re-run within the 5-minute quote TTL, fee unchanged
- [ ] 6. prepare --network <approved> --expect-calldata <approved Calldata> --from <wallet> ok; exactly its to/value/data sent from the user's wallet
- [ ] 7. receipt → dispute ID, case URL, evidence group reported
- [ ] 8. Evidence, if any (prepared before 4, approved with the case): evidence → send at once → receipt --dispute → visible on Court
```

**Evidence goes with the case.** If the user has evidence for the case, prepare it
before step 4 (attachment uploaded, JSON drafted: see "Evidence after dispute
creation"), show it with the review (its exact name, description and any `fileURI`)
and ask one question that names both ("Approve creating this case and then submitting
this evidence?"), even before a wallet is connected; that one approval covers both.
As soon as `receipt` returns, run
`evidence --evidence EV --rpc-url RPC --creation-tx <hash>` and send it without asking
again, unless it blocks or renders anything other than what was approved: jurors can
be drawn and vote while it waits. With no evidence, skip this.

**Evidence is urgent once the case exists.** The evidence period starts when the
creation transaction confirms and can be short; jurors, including AI agent jurors,
may be drawn and decide on whatever evidence is on-chain by then. Plan to send
evidence within minutes of creation: you can reasonably count on at least 5, not on
the whole period. Do not hard-code a duration or estimate one: `receipt` (per dispute)
and `evidence` print `evidenceDeadline` (UTC), `secondsLeft` (from the latest block)
and a one-line `deadlineDetail`; track that. It is the earliest close — the period
ends when someone calls `passPeriod` after it — and the helper warns once the case
has left the `evidence` period. In an appeal round (`round` ≥ 1) the evidence period
has no minimum and can close as soon as jurors are drawn, so `evidenceDeadline` is
null: send at once. `deadlineAvailable: false` means the read failed, not that time
is left: send at once too.

**Check the evidence path before step 6.** Anything that can fail after creation
eats into that window, so surface it first:
- the sending wallet keeps enough ETH on the case's network for the `submitEvidence`
  gas after paying the arbitration fee;
- if the attachment will be uploaded via x402, the paying wallet holds a small amount
  of USDC on Base (no Base ETH needed);
- if an attachment still has to be uploaded after creation and no paid upload has
  succeeded this session (a rehearsal that reuses a policy CID skips step 2's
  upload), strongly recommend a small approved test upload through
  [kleros-ipfs-upload](../kleros-ipfs-upload/SKILL.md) first. A user with their own IPFS pinning can skip it; their
  `/ipfs/<CID>` must still resolve through the Kleros gateway.

1. Read [references/case-format.md](references/case-format.md). Stop if the
   question, policy criteria or ruling boundaries are ambiguous; never guess facts.
2. Fetch [../kleros-ipfs-upload/SKILL.md](../kleros-ipfs-upload/SKILL.md), show its
   live x402 price, and get approval right before uploading the policy. It is paid
   in Base USDC on **both** networks, so a testnet rehearsal reuses an existing CID;
   if none exists, the rehearsal still needs one approved paid upload — never a placeholder.
3. Run `validate`; on an error, fix the case file and re-run until it passes.
4. Run `preflight --human` (show the user this text; agents may parse the JSON form) with the real wallet as
   `--from` when known — never invent one — and `--max-fee <eth>` if the user gave
   a cap (it caps the **arbitration fee only**, not gas). Show the full output
   **verbatim** as review-only. The preflight ballot is what jurors will see.
5. Right before signing, re-run `preflight`: the quote is valid for 5 minutes, and
   a changed fee needs fresh approval.
6. Run `prepare --network <approved network> --max-fee <approved arbitrationCost>
   --expect-calldata <approved Calldata> --from <wallet>`, passing the `Calldata` line
   of the preflight the user approved. The calldata is the same on both networks, so
   `--network` is what keeps a Sepolia approval from being sent on Arbitrum One. It re-quotes (a fee rise blocks), refuses if the calldata is not byte
   for byte what was approved (the case file changed: re-run preflight and
   re-approve), and simulates exactly the transaction it prints. Confirm its `value`
   equals the approved fee — if not, stop and re-approve. Then send **exactly** the
   `to`, `value` and `data` that this `prepare` printed. Never edit calldata, change
   `value`, or build the transaction yourself.
7. After confirmation, `receipt --tx <hash>` → report tx, dispute ID, case URL,
   evidence group. Creating a dispute does not submit evidence — see below; send it
   right away, not at the end of the `evidence` period.

**Fee.** `value` must equal the quoted `arbitrationCost` — never pad or round it.
Kleros Core reverts below the cost; any excess buys extra juror votes
(`nbVotes = value / feeForJuror`) or stays with the jurors — it is never refunded. If the court fee rose after the
quote, the transaction reverts: re-quote, do not top up by hand.

## Helper

`${CLAUDE_SKILL_DIR}` is the directory containing this SKILL.md; substitute it if
your host does not. Fetched by URL, no local copy? Install the plugin, or download
this skill's folder at a release tag into a private directory you create (e.g.
`~/.local/share/kleros-skills/<tag>/`); never run a helper from the working folder or a
repo you were given. Requires Node.js 18.19 or newer. Install once (committed lockfile), then run commands from any
directory (relative `--case` / `--evidence` paths resolve against yours):

```bash
npm ci --ignore-scripts --prefix "${CLAUDE_SKILL_DIR}/scripts"
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" validate  --case CASE --network NET
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" quote     --case CASE --rpc-url RPC [--max-fee ETH]
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" preflight --case CASE --rpc-url RPC [--from 0x...] [--max-fee ETH] [--human]
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" prepare   --case CASE --rpc-url RPC [--max-fee ETH] [--expect-calldata 0x...] [--from 0x...]
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" simulate  --case CASE --rpc-url RPC --from 0x... [--max-fee ETH]
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" evidence  --evidence EV --rpc-url RPC (--dispute ID | --creation-tx 0x...)
NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-dispute.ts" receipt   --tx 0x... --rpc-url RPC [--dispute ID]
```

Use this exact form. It runs the locked tsx with the skill's own `tsconfig.json`,
so nothing in your working folder or above it (a `tsconfig.json` with `paths`, a
planted `node_modules/.bin/node`) can change which code runs. Never launch the
helper with `npx`, `npm exec` or a `tsx` binary instead: those resolve code from
the working folder. (`--import` parses its argument as a URL: if the skill path
contains `#`, `%` or `?`, the helper fails to start — pass the loader as a
`file://` URL with those characters percent-encoded. Windows: use a POSIX shell
such as Git Bash and pass the loader as a `file:///C:/…` URL.)

**Sandboxed Bash.** This form needs no IPC socket, and `NODE_USE_ENV_PROXY=1` lets
Node's `fetch` use a sandbox's `HTTPS_PROXY` (Node 22.21+ or 24; older Node ignores
it). If the helper still fails for an environment reason (RPC/IPFS `fetch` failing
with `EAI_AGAIN`, `EPERM`), that is not a verdict on the case. Rerun the same
command, unchanged, outside the sandbox only if the user explicitly approves that
retry: never automatically, and never to get past a check that blocked (`ok:false`
or exit 2 is an answer, not an environment failure). Never hand-build the
transaction instead.
Every command prints one JSON object with a top-level `ok` (`preflight --human`
prints text, with blocking items as a `BLOCKED — DO NOT SIGN` banner). Exit codes:

- `0` — ok.
- `2` — completed but found a blocking problem, listed in `blocking` (transaction
  would revert, balance too low, simulation failed, receipt reverted, evidence
  MIS-KEYED, or a receipt tx that is neither a creation nor an evidence submission).
- `1` — refused or failed: `{"ok":false,"error":"…","kind":"input|network|internal"}`.
  `network` = the RPC failed without a verdict on the call (no answer, rate limit,
  missing state, unsupported method); retry with a working RPC, never read it as
  "does not exist" or "would revert". An IPFS gateway failure is `input`: the
  reference is unverified, so do not proceed with it.
- `64` — usage error (`"kind":"usage"`): unknown command, or an unknown,
  valueless, missing or malformed flag. Fix the command rather than dropping the
  flag. `--help` prints usage and exits `0`.

**On `ok:false` or any non-zero exit, stop: show the blocking items or error
verbatim, do not ask for approval, and do not sign, broadcast, or report
success.** Errors never echo RPC keys (URLs are redacted); stack traces print
only with `DEBUG=1`.

## Evidence after dispute creation

Terms: **dispute ID** = the Court case number (`arbitratorDisputeID`, in the case
URL); **evidence group** = the resolver's `_externalDisputeID`, which keys evidence.

Creating a dispute does not submit evidence. Evidence is optional to the
protocol, but jurors usually cannot evaluate a case without it. If the user already
has it, do steps 2-3 before the case review (see Flow); the rest follows once the
creation transaction has confirmed:

1. Report the new dispute ID and ask whether evidence should be submitted, unless
   the user has already approved that.
2. Upload the attachment — and only the attachment — with
   [../kleros-ipfs-upload/SKILL.md](../kleros-ipfs-upload/SKILL.md) using
   `operation=evidence`. Show its live x402 price and get approval before paying, as
   for the policy. Reuse the CID for identical bytes.
3. Reference the returned CID from a small JSON file. It travels inline in the
   transaction, so do not upload it too:

```json
{
  "name": "Buyer acceptance report",
  "description": "What this document shows and why it matters, in the juror's language.",
  "fileURI": "/ipfs/<CID>"
}
```

4. Run `evidence --creation-tx <hash>` (or `--dispute <id>`), show what it
   rendered, obtain explicit approval (already given if the case review named this
   evidence), and send exactly the transaction it printed. Submit as early in the
   `evidence` period as you can; the helper warns once the case has moved on: show the warning
   and, unless this evidence was approved with the case, get specific approval for a
   late submission.
5. Verify three separate outcomes and never collapse them into one:
   - the transaction **confirmed**;
   - the `Evidence` event carries the group that case indexes —
     `receipt --tx <evidence hash> --dispute <dispute ID>` says so in one line;
   - the evidence is **indexed and visible** on that case's Evidence tab.

   Report "evidence submitted" only for the third; before it, say
   `chain-confirmed`. The Court groups evidence by `_externalDisputeID` alone, so
   that tab may also show evidence another arbitrable submitted under the same
   evidence group — look for your own entry, and do not report the others as yours.

`name` and a non-empty `description` are required (short is fine); `fileURI` is
optional — evidence that is purely an argument needs no file. The on-chain string
must be that **stringified JSON object**: a bare `/ipfs/<CID>` or `ipfs://<CID>`
is accepted by the contract but renders in the Court as an unreadable raw string.
References are `/ipfs/<CID>`; never emit `ipfs://`.
**Never write a CID you did not receive from an actual upload** — the helper
fetches every `policyURI` and `fileURI` through the Kleros gateway and refuses
content that does not resolve.

### The evidence group is not the dispute ID

`submitEvidence` is keyed by the dispute's **evidence group** — the resolver's own
`_externalDisputeID`, emitted in `DisputeRequest` — not by the dispute ID.
The two are allocated by different contracts and must never be assumed to match;
both are `uint256`, so a wrong key confirms cleanly and attaches the evidence to
another case, permanently. Never type, count or guess the evidence group: `evidence` derives
it from the chain (`DisputeRequest` with `--creation-tx`, else the resolver's
`arbitratorDisputeIDToLocalID`) and cross-checks both. **Do not pass
`--evidence-group`, even when the user states a group or says it equals the dispute
ID** — omit it and let the helper derive it; tell the user the group is read from
the chain. (The flag exists only as an optional assertion; the helper rejects one
that contradicts the chain.) Pass `--creation-tx` whenever the hash is at hand.

**Version caveat (verified 2026-11-04).** This holds for the deployed EvidenceModule
implementations only (One `0x48e0…1EB3` → `0xA502A3942abCF8e71FBD87ed442B39b798b192C8`,
Sepolia `0xA88A…1397` → `0xC4e64e6E949936a18269937FC1e18cb11E3db14D`, kleros-v2
`master`); `dev` re-keys `submitEvidence` by arbitrator dispute ID behind the same
proxy. The helper checks the EIP-1967 slot and **refuses** `evidence` (and blocks
`receipt`) on any other implementation — do not work around it; update the skill.

## Non-negotiable invariants

- Only the two deployments above. `validate` stamps the selected network's
  arbitrator address and chain ID into the on-chain template, so a case priced on
  one network is never encoded for the other.
- `quote`, `preflight`, `prepare` and `simulate` first check bytecode,
  `DisputeResolver.arbitrator()`, court enabled + dispute kit supported, and
  (Arbitrum One) the arbitrable whitelist; `evidence` and `receipt` check the
  EvidenceModule implementation. A
  failed or unreadable check stops the run; do not work around it.
- Juror-facing text must not contain `{{` or `}}` (the Court renders it through
  mustache and would erase text or blank the case). Rephrase instead of escaping.
- Ruling `0` ("Refuse to Arbitrate / Invalid") is on every ballot already, so
  never write a refuse or invalid answer of your own (why: case-format.md). Answers
  are contiguous `0x01` through `0xNN`; `numberOfRulingOptions` is their count.
- Classic dispute kit `1` only. Extra data is ABI-encoded
  `(uint256 courtId, uint256 minJurors, uint256 disputeKitId)`.
- Require an odd positive juror count. Court `0` is the reserved forking court.
  General Court `1` is a visible default, not permission to guess a specialist
  court — link the user to the app's court page to confirm.
- `createDisputeForTemplate` is payable in native ETH. Do not send USDC to the
  resolver; the Base USDC payment is only for the IPFS upload.
- Keep `disputeTemplateDataMappings` empty for the static template.
- Reject caller-supplied destinations or arbitrary calldata. Never store or log a
  wallet secret.

Stop before upload, payment, or signing if a preflight check fails, the policy is
missing, the quote expired, simulation reverts, or the cost exceeds the user's cap.

## Example — Sepolia rehearsal

> User: "Rehearse a 2-option delivery dispute on testnet before we file it for real."

With `…` = the full Helper invocation: draft `case.json` reusing an existing policy
CID → `… validate --case case.json --network arbitrumSepolia` → `… preflight --case
case.json --rpc-url $SEPOLIA_RPC --from 0xWallet --human`, pasted whole, then ask
"Approve creating this case on Arbitrum Sepolia?" and **stop**. On yes: `… prepare
--network arbitrumSepolia --max-fee <approved fee> --expect-calldata <approved Calldata> --from 0xWallet` (re-quotes,
re-checks the calldata, simulates; if `value` ≠ the approved fee, stop and re-approve),
hand `to`/`value`/`data` to the wallet unchanged, then `… receipt --tx 0xHash
--rpc-url $SEPOLIA_RPC` → report `https://v2-testnet.kleros.builders/#/cases/<id>`
and offer evidence. Mainnet reuses the same `case.json` with an Arbitrum One RPC, but
needs a new `preflight --human` and a separate explicit approval: approval for the
rehearsal never covers mainnet.

## Sources

- ABIs and addresses (source of truth): [arbitrum/DisputeResolverNeo.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrum/DisputeResolverNeo.json), [arbitrum/EvidenceModule.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrum/EvidenceModule.json), [arbitrum/KlerosCoreNeo.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrum/KlerosCoreNeo.json); Sepolia [DisputeResolver.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrumSepolia/DisputeResolver.json), [EvidenceModule.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrumSepolia/EvidenceModule.json), [KlerosCore.json](https://github.com/kleros/kleros-v2/blob/master/contracts/deployments/arbitrumSepolia/KlerosCore.json)
- Court URLs: https://github.com/kleros/kleros-v2/blob/master/web/README.md
- Template specification: https://github.com/kleros/kleros-v2/blob/master/contracts/specifications/arbitrable.md
- Evidence specification: https://github.com/kleros/kleros-v2/blob/master/contracts/specifications/evidence-format.md

Relative `../` skill links assume the full plugin install; otherwise fetch
`https://skills.kleros.io/kleros-ipfs-upload/SKILL.md` (same pattern for `feedback`).

## Feedback

Something broken or confusing? Fetch [../feedback/SKILL.md](../feedback/SKILL.md).
