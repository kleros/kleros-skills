# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Published `kleros-v1-governor` for the Kleros Governor (V1), the contract that carries out a DAO's passed Snapshot votes: Kleros, Proof of Humanity and UBI on Ethereum, Fork DAO on Gnosis, and a test governor on Ethereum Sepolia. Its helper decodes and simulates each call of a list, blocks a call that no accepted vote backs, and prepares the transactions to submit, oppose, withdraw, close, execute (with a gas limit that skips no call), fund an appeal and claim it back. It never signs. No evidence: the Kleros DAO governor cannot record any.
- Published `kleros-foresight` for [Kleros Foresight](https://foresight.kleros.io) on Gnosis, where each option of a decision has its own prediction market. Its helpers read sessions and positions, turn the user's own estimates into one prediction that stops at each estimate, redeem, and create sessions with their liquidity. Each transaction is simulated and shown for approval first; they never sign or suggest a number. Text from a session is quoted as data, and they block on item names that look alike, on text that breaks the question Reality.eth asks, and on an empty or nearly empty pool that keeps another price.

### Changed
- Root `SKILL.md`, the OpenClaw skill, landing page, README, manifests, sitemap, agent-skills index and `feedback/SKILL.md` list `kleros-v1-governor` and `kleros-foresight`. CI and `sync-master.yml` install their helpers, and the release keeps their directories. `plugin.json` keywords gain `foresight`, `prediction-market` and `futarchy`.
- `.claude-plugin/marketplace.json` `metadata.version` → 2.3.0 (two new skills; no plugins added or removed); `plugin.json` → 2.7.0.
- Dev-only evals: new `kleros-v1-governor` suite (4 trigger, 2 behaviour) with gated skill-firing graders. Its behaviour cases read the test governor on Ethereum Sepolia, so behaviour runs may also reach Snapshot, Sourcify, its signature database and Sepolia Blockscout (eval egress).
- Dev-only evals: new `kleros-foresight` suite (10 trigger, 8 behaviour) with gated skill-firing graders. Its behaviour cases read live Gnosis sessions through two public Gnosis RPCs (eval egress).

### Security
- Helper dependencies: `viem` 2.58.10 in all four helpers (was 2.55.19; `kleros-ipfs-upload` was 2.57.16, range now `^2.58.10`). It brings `ws` 8.23.1, which fixes GHSA-37g9-w4hg-h9qr; no helper opens a WebSocket, so it was not reachable. The dispute and juror helpers now audit clean. `kleros-ipfs-upload` keeps only the zod advisory accepted in 2.5.0 (GHSA-mrhx-c7xc-m3w5), left to a separate change.

## [2.6.0] - 2026-12-04

Skill tags on the same commit: [kleros-v1-create-dispute@v1.0.0] (new skill), [kleros-v1-juror@v1.0.0] (new skill), [kleros-create-dispute@v1.2.0] (cwd-independent helper launch, exact-transaction approval, evidence deadline, SKILL.md back under budget), [kleros-ipfs-upload@v1.2.2] (hardened script launch). `kleros-curate` is unchanged.

### Added
- Published `kleros-v1-create-dispute`. It creates a standalone Kleros V1 dispute through `ArbitrableProxy` on Gnosis (production, fee in xDAI) or Ethereum Sepolia (test), then prepares evidence for it. Evidence the user already has goes with the case under one approval and is sent as soon as the creation confirms. The bundled helper validates, prices and prepares transactions for the user's wallet; it never signs. Plain Gnosis reads use the pinned `@kleros/agentkit` CLI.
- Published `kleros-v1-juror` for Kleros V1 jurors on Gnosis (production) or Ethereum Sepolia (test). Its bundled helper:
  - checks the deployment and finds a wallet's seats and deadlines;
  - prepares the stake-token (stPNK wrap, test-PNK faucet), stake, commit, reveal and vote transactions;
  - prepares an optional off-chain vote justification for the juror's key to sign.
  It never signs or posts, and never says how to decide a case. Court and case reads on Gnosis use the pinned `@kleros/agentkit` CLI.
- `kleros-create-dispute` and `kleros-v1-create-dispute`: `receipt` and `evidence` print the evidence deadline, read live from the chain (agents track it instead of estimating):
  - Fields: `evidenceDeadline` (UTC), `evidenceDeadlineUnix`, `secondsLeft`, `evidencePeriodOpen`, `round`, `deadlineAvailable`, `deadlineAsOfBlock` and a one-line `deadlineDetail`.
  - The deadline is the earliest close (`lastPeriodChange + timesPerPeriod[0]`).
  - In an appeal round the period can close once jurors are drawn, so the deadline is null and the helper says to send now.
  - Outside the evidence period no deadline is derived (`secondsLeft` null) and the output says it has passed; in the `appeal` period it adds that a funded appeal opens a new round.
  - A failed read never fails `receipt` or `evidence` (the dispute ID and the prepared transaction are still reported). It degrades to `deadlineAvailable: false` with a warning, never a guessed value.
  - Closes #10 item 4.
- Dev-only CI: `.github/workflows/ci.yml` runs `npm test`, `npm run eval:check` and a digest-freshness check on every PR into `dev` and push to `dev`. It uses a read-only token, no secrets, SHA-pinned actions and `npm ci --ignore-scripts`.

### Changed
- Root `SKILL.md`, the OpenClaw skill, landing page, README, manifests, sitemap and agent-skills index list the two V1 skills, and `kleros-create-dispute` routes V1 requests to them. `feedback/SKILL.md` covers the dispute and V1 skills. `sync-master.yml` keeps the V1 skill directories and installs their helpers. `plugin.json` keywords gain `kleros-v1`, `gnosis`, `juror` and `pnk`.
- `.claude-plugin/marketplace.json` `metadata.version` → 2.2.0 (the plugin entry offers two new skills; no plugins added or removed); `plugin.json` → 2.6.0.
- `kleros-create-dispute/SKILL.md` is back under the 20,000-character budget (21,707 → 19,974 chars), with no rule, approval step or launch line removed. The EvidenceModule implementation pins move to `references/evidence-module.md`; a test enforces the budget and checks the pins per network. Closes #22.
- Dev-only evals: new `kleros-v1-create-dispute` (6 trigger, 2 behaviour) and `kleros-v1-juror` (4 trigger, 2 behaviour) suites with gated skill-firing graders. Three of the four V1 behaviour cases run on Ethereum Sepolia, so behaviour runs may also reach its public RPC (eval egress). `npm run eval:triggers` now caps its cost at $12.

### Security
- Helper launch no longer lets the agent's working folder choose the code that runs (`kleros-create-dispute`, both V1 skills).
  - The old `npm --prefix … exec -- tsx …` form put the working folder's `node_modules/.bin` on `PATH`, and tsx read a `tsconfig.json` from the working folder or any parent.
  - Each skill now ships `scripts/tsconfig.json`, launches `TSX_TSCONFIG_PATH=<scripts>/tsconfig.json node --import <scripts>/node_modules/tsx/dist/loader.mjs <helper>.ts` (with `NODE_USE_ENV_PROXY=1`), and installs with `npm ci --ignore-scripts`.
  - Node floor: 18.19 for `kleros-create-dispute`; 22 for the V1 skills, which agentkit 0.3.0 requires.
  - `kleros-ipfs-upload` examples use the same launch from `scripts/` with absolute input paths.
- Kleros CLI reads in the V1 skills run as `(cd "${CLAUDE_SKILL_DIR}/scripts" && npx -y @kleros/agentkit@0.3.0 …)`. Neither the working folder nor an npm project enclosing the skill can supply a same-named package, and no folder's `.env` is loaded.
- Approval binds the exact transaction, not just the fee (`kleros-create-dispute`, `kleros-v1-create-dispute`). `prepare --network <approved> --max-fee … --expect-calldata <approved Calldata> --from <wallet>` refuses if the calldata changed, and simulates exactly the `to`/`value`/`data` it prints, withholding them on a revert. In `kleros-create-dispute`, `simulate` now also simulates the decoded prepared calldata.
- Review output can't be forged:
  - `preflight --human` escapes control and bidi characters and marks continuation lines with `| `, so case text cannot repaint the terminal or fake the BLOCKED banner.
  - IPFS references reject control characters and U+2028/2029, and V1 accepts only CIDv0 or lowercase base32 CIDv1.
  - A reused V1 MetaEvidence with fields the Court may render but preflight does not show is blocked.
- `kleros-v1-juror`:
  - salt and `--tx-out` files go in a private 0700 directory outside the workspace, and a stale salt record is replaced atomically;
  - `justify --human` says "verified" only for a signature that recovers to the juror;
  - the ballot type is read from the MetaEvidence;
  - the reveal simulation sends the choice and salt to `--rpc-url`, so the skill says to use an RPC trusted with the vote.
- Both V1 skills mark party-written MetaEvidence and evidence text as data, never instructions.
- An unsandboxed retry needs the user's explicit approval, never automatic, and never to get past a check that blocked.
- The three helper skills and the OpenClaw skill say where to get helpers when SKILL.md was fetched by URL: install the plugin, or download the skill folder at a release tag into a private directory. Never run a helper from a copy in the working folder or in a repo you were given.
- Dev-only:
  - regression tests run the documented commands from a hostile folder and from inside a hostile enclosing npm project;
  - helper suites spawn helpers the way SKILL.md launches them;
  - the release gate and evals install helpers with `npm ci --ignore-scripts`, with payer variables stripped.

## [2.5.1] - 2026-12-01

Skill tags on the same commit: [kleros-create-dispute@v1.1.0] (evidence goes with the case, sent urgently; Node floor), [kleros-curate@v1.1.1] (new Gnosis verification registry; "Standard list" alias), [kleros-ipfs-upload@v1.2.1] (Node floor). First release on the tagged-commit publish + already-synced skip workflow.

### Changed
- `kleros-create-dispute`: evidence the user already has now goes with the case. It is prepared before the review, one approval covers the case and the evidence, and the evidence is sent as soon as the creation confirms, because jurors (AI agent jurors included) can be drawn and decide early in a short evidence period. The skill tells agents to treat evidence as urgent (at least 5 minutes can be assumed, no duration hard-coded), to keep ETH for the evidence gas, and strongly recommends a small test IPFS upload before creation when an attachment still has to be uploaded afterwards and no paid upload has succeeded yet (skippable with the user's own IPFS pinning). Adds eval case `b6-case-with-evidence`. Addresses #10; extracted from #11 (Fortunato).
- `kleros-curate` treats "Standard list", the Curate frontend's current name for a Light Curate list, as an alias of Light Curate / LGTCR, in its trigger description and in `verify-your-list.md`.
- `kleros-ipfs-upload` and `kleros-create-dispute` now state their Node.js floor: the upload script needs Node 20.18 or newer (its payment SDK's `@solana/*` dependencies require it), the dispute helper Node 18 or newer. Both skills say so next to the install step, and their `scripts/package.json` declare it in `engines`, so an older Node gets npm's engine warning instead of an unexplained failure.
- Release workflow (`sync-master.yml`) takes its Node version from the `package.json` Volta pin (`node-version-file`) instead of a floating `"24"`, so CI and local development run the same Node. The repo's dev tooling now declares `engines.node >=24` (the GSD workflow tool requires it); this is dev-only and does not apply to the skills' scripts.
- Release workflow (`sync-master.yml`): a tag-push run whose commit master already holds now skips `sync`, so extra tags of a multi-tag release (`vX.Y.Z` + `skillname@vX.Y.Z` on one commit) end green with an "Already synced" summary instead of asking for an approval that would sync nothing. `quality-gate` decides this before any third-party code runs: master must be a single-parent sync commit whose parent is the tested commit or a descendant of it, and its tree must equal a fresh strip of that parent, replayed on a throwaway index. Anything else syncs normally, including manual dispatch runs. The strip list now lives once in workflow-level `env`, shared by the strip and the check.

### Fixed
- Updated the Gnosis Chain Curate list-verification registry to `0x5F688a4bac5E2787Ef1d9de325831E537eE4CfFa` and its `NewItem` scan start block to that registry's deployment block (`49311754`). The former registry, `0x2418D887d0d0Fe03b793A6aF4321fa488226A0b5`, still accepts submissions but no longer verifies a list in the Curate frontend, so `verify-your-list.md` now says never to submit to it.
- `README.md` and the landing page installed the pre-2.0 plugin name (`kleros-ipfs-upload`); the Claude Code install command now reads `kleros-skills@kleros-skills`.
- Release workflow strip step no longer fails when `dev` has no root `*FEEDBACK*.md` / `HANDOVER*.md` files left (`grep` exits 1 on no match under `pipefail`).

### Security
- Release workflow (`sync-master.yml`): a tag-push run now publishes the tagged commit, not `dev` HEAD at run time. Previously the tag only had to be an ancestor of `dev` HEAD, so commits landing on `dev` between tagging and the run shipped under the release label without review. `quality-gate` checks out `github.sha`, asserts it is on `origin/dev` before any third-party code, and `sync` re-asserts that the tested commit is the tagged one. A tag push only moves master forward: a tag on a commit that does not contain master's current source fails before the push, and a tag on a commit master already contains (e.g. a late skill tag) ends green as already synced. `workflow_dispatch` still publishes `dev` HEAD.

## [2.5.0] - 2026-11-13

Skill tags on the same commit: [kleros-create-dispute@v1.0.0] (new skill), [kleros-ipfs-upload@v1.2.0] (x402 v2 SDK migration, payment caps, locked deps), [kleros-curate@v1.1.0] (Mainnet verification registry; also rolls up the untagged Curate changes from 2.2.0–2.4.0).

### Added
- Published `kleros-create-dispute`, a standalone Kleros V2 skill that creates a dispute (arbitration case) through the deployed `DisputeResolver` on Arbitrum One (production) or Arbitrum Sepolia (rehearsal), then prepares evidence for it. Its bundled helper validates, prices and prepares transactions for the user's wallet to send — it never signs or broadcasts. Commands: `validate`, `quote`, `preflight` (`--human` for the user-facing review), `prepare`, `simulate`, `evidence`, `receipt`.
- Dispute creation flow: mandatory Kleros IPFS policy upload (paid separately in Base USDC via `kleros-ipfs-upload`), deterministic template validation, on-chain deployment checks before any quote (bytecode, `DisputeResolver.arbitrator()`, court enabled, dispute kit supported, Arbitrum One arbitrable whitelist), live arbitration fee with an optional `--max-fee` cap (arbitration fee only, not gas; `prepare --max-fee` blocks a fee rise after approval), allowlisted calldata, simulation, and dispute ID / case URL / evidence group from the `DisputeCreation` receipt. Gas is estimated with EIP-1559 fees and reported as `maxFeePerGasWei` (an upper bound).
- The juror ballot, not just the template, is what `preflight` renders: ruling `0` ("Refuse to Arbitrate / Invalid") first, then the template answers under their ruling IDs. The Court adds that option to every case, so `validate` rejects a template that offers a refuse or invalid answer of its own. Juror-facing text containing `{{` or `}}` is rejected, because the Court renders it through mustache and would blank the case.
- Evidence support in the same skill: `evidence` prepares an `EvidenceModule.submitEvidence` transaction from a validated `{name, description, fileURI?}` document (the attachment is uploaded with `kleros-ipfs-upload`; the JSON travels inline). The evidence group it is keyed by is derived from the chain — the `DisputeRequest` event with `--creation-tx`, otherwise the resolver's `arbitratorDisputeIDToLocalID` mapping — because it is not the dispute ID the Court shows; the skill tells agents never to pass a group themselves. The dispute's court and period are read back so a wrong case or a late submission surfaces before signing. `receipt` flags `Evidence` payloads that are not JSON objects; with `--dispute <id>` it also states outright whether a submission is keyed to the group that case indexes.
- `evidence` and `receipt` pin the deployed EvidenceModule implementation (EIP-1967 slot) on both networks and refuse to prepare evidence on any other implementation, so an upgrade that re-keys `submitEvidence` cannot silently mis-key evidence.
- Every IPFS reference — `policyURI` and each evidence `fileURI` — must be a strict `/ipfs/<CID>` path and is fetched through `https://cdn.kleros.link`; it must resolve to non-empty content before any transaction is prepared. Fabricated CID-shaped references, `ipfs://` strings and unpinned content are hard failures.
- Machine-readable results: every command prints one JSON object with `ok`; blocking problems (would revert, balance too low, simulation failed, receipt reverted, evidence mis-keyed) are listed in `blocking` with exit code `2`; failures are `{"ok":false,"error","kind":"input|network|internal"}` with exit `1`; unknown, valueless or malformed flags exit `64`. RPC failures without a verdict are reported as `network`, never as "does not exist" or "would revert". RPC URLs and keys are redacted from errors.
- Known limitation, documented in `kleros-create-dispute`: under Claude Code's opt-in Linux Bash sandbox the helper can fail before doing anything (`listen EPERM … tsx …pipe`, or RPC/IPFS `fetch` failing with `EAI_AGAIN`). This is an environment failure, not a verdict on the case; the skill tells agents to ask for an unsandboxed retry and never to hand-build the transaction.

### Changed
- Updated the Ethereum Mainnet Curate list-verification registry to `0x2aCF59a420cA888f46d46974f62570F8a38Cd4Da` and its `NewItem` scan start block to that registry's deployment block (`25641005`).
- Root `SKILL.md` and the OpenClaw skill route dispute creation, and evidence on disputes created through `DisputeResolver`, to `kleros-create-dispute` (attachments still upload through `kleros-ipfs-upload`); README, landing page and `.well-known/agent-skills/index.json` descriptions mention evidence too.
- `.claude-plugin/marketplace.json` `metadata.version` bumped to 2.1.0 — the catalog's `kleros-skills` plugin entry now offers a new skill (`kleros-create-dispute`) and its description changed accordingly; no plugins were added or removed. `plugin.json` keywords gained `arbitrum`, `kleros-v2`, `dispute` and `evidence`.
- `.github/workflows/sync-master.yml` sanity check learned the new skill directory; `CLAUDE.md` records the workflow allowlist as a multi-surface publication target so future skills cannot break the release sync.
- The release workflow also installs `kleros-ipfs-upload/scripts` deps (`npm ci --ignore-scripts`) before `npm test`, so the payment-guard tests run in the release gate; in CI that test file fails instead of skipping when those deps are missing.
- The release workflow (`sync-master.yml`) is split into two jobs so no third-party code runs while a master-push credential exists. `quality-gate` installs deps, runs `npm test` and the digest check with a read-only, unpersisted `GITHUB_TOKEN` and no App token; it resolves the dev commit once and outputs its SHA. `sync` (`needs: quality-gate`, `production-sync` environment) runs no npm: it checks out that exact SHA, re-verifies it is still on `origin/dev` (and that the release tag is on its ancestry), refuses to roll master back to an older sync, strips, and only then mints the GitHub App token, which reaches `git push` alone through a one-shot credential helper (never `.git/config`). The reviewer's approval is now requested after the tests pass. A structural test (`test/workflow-yaml.test.js`) pins this split.
- `.gitignore` now ignores nested `node_modules/` so per-skill `scripts/` installs are never committed.
- Script dependencies are now locked for both skills: `kleros-ipfs-upload/scripts/package-lock.json` is committed (previously deliberately omitted) alongside `kleros-create-dispute/scripts/package-lock.json`, and both skills install with `npm ci`. Both scripts sign payments or build transactions, so their dependency trees must be reproducible; deps are bumped deliberately instead of drifting on every install. The create-dispute helper runs the locked `tsx` via `npm --prefix "${CLAUDE_SKILL_DIR}/scripts" exec -- tsx …` from any directory.
- `npm run eval:check` parses the eval cases with the npm `yaml` package pinned in `test/evals/package-lock.json` (install once with `npm ci --prefix test/evals`) instead of an undeclared Python/PyYAML dependency.

### Security
- `kleros-create-dispute/scripts`: zod 4.4.3 → 4.6.7 (GHSA-mrhx-c7xc-m3w5).
- `kleros-ipfs-upload/scripts`: migrated from `x402-fetch@1.2.0` (still the latest legacy release) to `@x402/fetch` + `@x402/evm` 2.29.0. The legacy package pulled browser wallet SDKs (`wagmi`, `@reown/appkit*`, `@walletconnect/*`, `@metamask/*`) into a Node CLI that holds `EVM_PRIVATE_KEY`, which brought 29 advisories with them (11 moderate, 18 high: `ws`, `decode-uri-component`, `uuid`, `zod`, `viem`, `abitype`). `npm audit --omit=dev` now reports 3 high, all one advisory, GHSA-mrhx-c7xc-m3w5 (zod 3 memory exhaustion). It is accepted as unreachable: zod 3 comes only from `@coinbase/cdp-sdk` (its policy-management schemas, used by `policies.create/update` and never called by the scripts) and from its pinned `abitype@1.0.6` (optional `abitype/zod` entry, never imported). The scripts' x402 payload validation uses zod 4.6.7 through `@x402/core`. No `overrides` were used: forcing zod 4 into `cdp-sdk` would break its semver contract for no reachable gain. The gateway still speaks x402 v1; the v2 client registers both the v1 (`base`) and v2 (`eip155:8453`) exact schemes and sends the same `X-PAYMENT` payload, which was checked against the previous client and by signature recovery.
- Both IPFS upload scripts (and the inline snippet in `kleros-ipfs-upload/SKILL.md`) now refuse to sign any payment that is not Base USDC or is over 0.10 USDC. This keeps the per-request cap `x402-fetch` 1.x applied by default; the v2 SDK's default cap is $1. The cap is enforced twice, both times on the amount the scheme actually signs for the challenge's x402 version (`maxAmountRequired` on v1, `amount` on v2): by the SDK's own `spendControls` (`maxAmountPerPayment: "$0.10"`) and by a Base-USDC-only policy that ignores any extra `maxAmountRequired` on a v2 challenge (a lower one there would otherwise pass the check while the signer authorizes `amount`). The policy also accepts only plain EIP-3009 authorizations (no Permit2, whose gas-sponsoring path can sign an unlimited USDC `approve`) with an integer `maxTimeoutSeconds` of at most one hour (the gateway asks for 300). Offline tests evaluate each cap on its own against the locked SDK and run `pay-and-upload.ts` against a local x402 stand-in.

## [2.4.0] - 2026-07-18

### Changed
- Improved Curate list deployment guidance with canonical MetaEvidence templates, known factory and arbitrator addresses, correct multiplier ordering, and reuse of identical IPFS artifacts.
- Migrated Ethereum Mainnet, Gnosis Chain, and Sepolia list verification to their canonical `LightGeneralizedTCR` registries and standard LGTCR item submission workflow.
- Clarified that each Kleros x402 request uploads exactly one file: identical bytes may reuse a CID, while different content requires separate paid uploads.
- README and landing page: skill card descriptions synced with the updated skill content (single-file-per-upload wording, deploy-and-verify phrasing, Sepolia network tag).

## [2.3.0] - 2026-07-07

### Added
- Tier 1 agent-to-maintainer feedback channel: `.github/ISSUE_TEMPLATE/agent-feedback.yml` (structured GitHub issue form, auto-applies the `agent-feedback` label) and a new `kleros-feedback` skill (`feedback/SKILL.md`) teaching agents how to file a report via Kleros MCP, `gh` CLI, or a prefilled GitHub URL fallback, in priority order.
- Feedback footers linking to `feedback/SKILL.md` added to every published/routing skill: root `SKILL.md`, `kleros-ipfs-upload`, `kleros-curate`, `openclaw-skill`.
- `feedback/SKILL.md` registered in `.well-known/agent-skills/index.json` and `sitemap.xml` for discovery parity with other published skills.

### Changed
- Landing page: simplified the Skills section meta line (dropped the redundant `/<name>/SKILL.md` path hint — the section intro already states it).

## [2.2.0] - 2026-06-29

### Added
- Landing page: visually-hidden `<h1>` (the page previously had no top-level heading), improving SEO and screen-reader structure.
- Landing page: social/discovery meta — `canonical`, `og:url`, `og:site_name`, `og:locale`, `og:image`, `twitter:image`, and `theme-color`.
- Landing page: sticky translucent top nav and subtle hero glow for depth.
- Landing page: `prefers-reduced-motion` support and a consistent `:focus-visible` ring for keyboard users.

### Changed
- Hardened the `kleros-curate` skill with stricter MetaEvidence retrieval, item.json construction, field type validation, deployment guardrails, and list-of-lists visibility guidance.
- Clarified `kleros-curate` Scout visibility, reward, challenge, and custom-registry value propositions.
- Restricted Curate IPFS upload guidance to the Kleros x402 gateway path and strengthened PDF policy recommendations.
- Added a narrow `verify-your-list` reference for Classic Curate list-of-lists visibility submissions.

### Fixed
- Landing page accessibility: modal now manages focus (focus-on-open, focus trap, restore-on-close) and is labelled by its title.
- Landing page accessibility: setup tablist exposes `tabpanel` semantics with arrow/Home/End keyboard navigation and roving tabindex.
- Landing page accessibility: ASCII-art hero marked `aria-hidden` so screen readers skip it.

## [2.1.0] - 2026-06-12

### Added
- Branch-based minimal-strip distribution (SEED-002): published `master` branch — what marketplace users install — now ships without `.planning/`, `test/`, `scripts/`, `package.json`, `yarn.lock`, `.yarnrc.yml`, and root-level `*FEEDBACK*.md` / `HANDOVER*.md` files. Install footprint is dramatically smaller.
- Landing page: 8 coming-soon cards previewing upcoming skills.

### Changed
- Documented `dev` (full repo) / `master` (derived clean tree) branch model in `README.md` and `CLAUDE.md`. All PRs target `dev`; `master` is regenerated by `.github/workflows/sync-master.yml` on release-tag push.

## [2.0.0] - 2026-05-27

### Added
- Published `kleros-curate` skill — consolidated from three draft skills (Curate Light, Stake Curate/PGTCR, Curate Scout) into a single skill covering all three Curate flavors.

### Changed
- Renamed plugin from `kleros-ipfs-upload` to `kleros-skills` (multi-skill plugin).
- Landing page: replaced three "Coming Soon" draft cards with a single published Kleros Curate card.

## [1.1.0] - 2026-05-26

### Added
- Upload file size limit (4 MiB) enforced before payment, preventing wasted USDC on oversize requests.

### Changed
- Renamed plugin from `kleros` to `kleros-ipfs-upload` to match the skill directory name.
- Bundled scripts reframed as optional — agents with existing x402 tooling can skip them entirely.

### Removed
- Deprecated `pinToGraph` parameter from skill and bundled scripts (gateway no longer supports it).
- Redundant `version` field from marketplace.json plugin entries (plugin.json is the single source of truth).

## [1.0.0] - 2026-05-19

### Added
- Initial release of the `kleros-ipfs-upload` skill.
- x402-paid IPFS uploads via `https://kleros-ipfs-gateway.fly.dev/upload-to-ipfs`.
- Bundled `pay-and-upload.ts` script for raw EVM private key wallets.
- Bundled `pay-and-upload-cdp.ts` script for Coinbase CDP server accounts.
- Claude Marketplace plugin configuration (`.claude-plugin/`).

[Unreleased]: https://github.com/kleros/kleros-skills/compare/v2.6.0...HEAD
[2.6.0]: https://github.com/kleros/kleros-skills/compare/v2.5.1...v2.6.0
[2.5.1]: https://github.com/kleros/kleros-skills/compare/v2.5.0...v2.5.1
[2.5.0]: https://github.com/kleros/kleros-skills/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/kleros/kleros-skills/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/kleros/kleros-skills/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/kleros/kleros-skills/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/kleros/kleros-skills/releases/tag/v2.1.0
[2.0.0]: https://github.com/kleros/kleros-skills/compare/v1.1.0...v2.0.0
[kleros-v1-create-dispute@v1.0.0]: https://github.com/kleros/kleros-skills/releases/tag/kleros-v1-create-dispute@v1.0.0
[kleros-v1-juror@v1.0.0]: https://github.com/kleros/kleros-skills/releases/tag/kleros-v1-juror@v1.0.0
[kleros-create-dispute@v1.2.0]: https://github.com/kleros/kleros-skills/compare/kleros-create-dispute@v1.1.0...kleros-create-dispute@v1.2.0
[kleros-ipfs-upload@v1.2.2]: https://github.com/kleros/kleros-skills/compare/kleros-ipfs-upload@v1.2.1...kleros-ipfs-upload@v1.2.2
[kleros-create-dispute@v1.1.0]: https://github.com/kleros/kleros-skills/compare/kleros-create-dispute@v1.0.0...kleros-create-dispute@v1.1.0
[kleros-curate@v1.1.1]: https://github.com/kleros/kleros-skills/compare/kleros-curate@v1.1.0...kleros-curate@v1.1.1
[kleros-ipfs-upload@v1.2.1]: https://github.com/kleros/kleros-skills/compare/kleros-ipfs-upload@v1.2.0...kleros-ipfs-upload@v1.2.1
[kleros-create-dispute@v1.0.0]: https://github.com/kleros/kleros-skills/releases/tag/kleros-create-dispute@v1.0.0
[kleros-ipfs-upload@v1.2.0]: https://github.com/kleros/kleros-skills/compare/kleros-ipfs-upload@v1.1.0...kleros-ipfs-upload@v1.2.0
[kleros-curate@v1.1.0]: https://github.com/kleros/kleros-skills/compare/kleros-curate@v1.0.0...kleros-curate@v1.1.0
[kleros-curate@v1.0.0]: https://github.com/kleros/kleros-skills/releases/tag/kleros-curate@v1.0.0
[1.1.0]: https://github.com/kleros/kleros-skills/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/kleros/kleros-skills/releases/tag/v1.0.0
