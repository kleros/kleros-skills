# kleros-v1-create-dispute test fixtures

Read-only captures (2026-11-26) and hand-written inputs; see each row.

| File | What |
|---|---|
| `metaevidence-onchain-QmNM6fv63.json` | Bytes served by `cdn.kleros.link` for `/ipfs/QmNM6fv63kZcajwFaNCV1eNthRjNAHx2e83jPrSjhnyYuo`, the single-select MetaEvidence of Sepolia ArbitrableProxy dispute 452 (local 76), written by the Dispute Resolver (carries its `dynamicScriptURI`). |
| `evidence-onchain-QmXhMSKGKe.json` | Bytes served for `/ipfs/QmXhMSKGKeXQY9G492S6KnkfqABsk6rkyGFeiwDJuC3REP`, evidence submitted to Sepolia dispute 458 (group 80). |
| `gnosis-454-*.receipt.json` | Verbatim `eth_getTransactionReceipt` results from `rpc.gnosischain.com`: creation of Gnosis dispute 454 (evidence group 81) and an evidence submission to it. Unmodified RPC output, so they keep the real sender. |
| `sepolia-458-*.receipt.json` | Creation of Sepolia dispute 458 (evidence group 80) and an evidence submission. The public node has pruned these receipts, so each file says in `source` / `synthetic` which parts are real (the ArbitrableProxy logs from Blockscout, the envelope from `eth_getTransactionByHash`) and which are filled in; the sender is the placeholder `0x…aa`, in `from` and in the Evidence `_party` topic. |
| `case-*.json`, `metaevidence-valid.json`, `evidence-valid.json`, `evidence-padded-fileuri.json`, `malformed.json` | Hand-written inputs for the offline tests. |
