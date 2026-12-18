# How Foresight works on chain

## One session

- A **parent market** holds the decision: one token per item, plus INVALID. Splitting 1 sDAI
  gives 1 of each; any complete set merges back to 1 sDAI.
- Each item has a **child market** priced in that item's parent token: UP, DOWN and INVALID.
  Splitting 1 item token gives 1 of each.
- UP and DOWN each trade against the item token in a Swapr pool. UP + DOWN is worth about 1.
- `estimate = lowest + price of UP × (highest − lowest)`. The app and this skill read it from
  the UP pool. The DOWN pool gives its own, `highest − price of DOWN × (highest − lowest)`.
  The two can differ by a few percent: fees make it not worth anyone's while to close the gap.

What 1 token pays, once the decision and the number are final:

| Token | Pays |
|---|---|
| Chosen item's token | 1 sDAI (with several winners, 1 ÷ number of winners) |
| Chosen item's UP | that × (result − lowest) ÷ (highest − lowest), between 0 and 1 |
| Chosen item's DOWN | that × the rest |
| Chosen item's INVALID | only if that item's question is answered "invalid"; then UP and DOWN pay 0 |
| Any token of an item that was not chosen | 0 |
| Session INVALID | only if the decision itself is answered "invalid" |

## The trade

For each estimate, the helper reads both pools and their price steps, then:

1. splits the amount into item tokens, then each traded item's tokens into UP, DOWN, INVALID;
2. sells the side priced above the estimate, up to what moves its pool to the estimate;
3. merges complete UP + DOWN + INVALID sets back into item tokens;
4. buys the other side with the proceeds, again only up to the estimate.

Every swap carries a price limit at the estimate, a minimum output (1% slippage by default)
and a 30-minute deadline, and pays the trade wallet. Amounts are sized with the pool's highest
fee (1.5%), since Swapr sets the real one at the moment of the trade. UP and DOWN stop within
one tick (0.01%) of the estimate. A leg under 0.01 token is skipped, and so is an item where
every leg is. With several sessions, one already at every estimate gets no share. Exact
approvals only, set back to zero after each swap.

The sales in step 2 can bring in more item tokens than step 4 needs while the DOWN or UP pool
is still short of the estimate. The review then names the pool that stops short; once it is
confirmed, the same `predict` without `--amount` puts those tokens to work.

Long predictions are cut into several transactions, about 5 items each. The first one also
turns the money into item tokens (and spends the credits), so the others need it to succeed
first. If a later one fails, the earlier ones stand. Run `positions`, then `predict` again
with the same estimates and no `--amount`.

## Trade wallet

One per address, at a fixed address the helper works out itself and compares with the chain.
Only its owner can move anything. The helper only ever sends funds between the user's own
address and their trade wallet, and to the contracts below. Before it offers a transaction,
a second public node must confirm the session's questions, range, markets and tokens.

- `deposit`, `withdraw`: move sDAI, xDAI, WXDAI or credits. `withdraw --session ID --token 0x…`
  moves one of that session's tokens out.
- `split --session ID --amount N`: sDAI into item tokens. With `--item NAME`: item tokens into
  UP, DOWN and INVALID.
- `merge --session ID`: every complete set back into sDAI, 12 items per transaction. This is
  how to leave early with no price risk on the part that is complete.
- `wallet-create`: rarely needed; the first prediction does it.

**Foresight Credits** are given out by Kleros to try the app. `--credits N` swaps the sDAI
behind them for xDAI inside the same transaction and splits it into the session.

## Results

Reality.eth answers each question, one bond against another: each challenge at least doubles
the bond and restarts the clock (about 3.5 days, read live as `finalAt`). Anyone can ask Kleros
Court to decide. `final` in the helper means Reality.eth is done. `resolve` then writes the
answer to the market, which anyone may do. Only after that can tokens be redeemed. The answer
"answered too soon" settles nothing: someone has to ask the question again on Reality.eth
(`reopenQuestion`), and the helper then follows the new one.

sDAI's rate rises in every block. When an amount depends on it, the approval code carries the
rate of its review, and the transactions are built with that rate again.

## Contracts (Gnosis, chain 100)

The helper compares each contract's code with the one this skill was checked against and stops
if it differs. None is upgradeable.

| Contract | Address |
|---|---|
| Session factory | [`0xa5CC8a7372a771d24B1Bd55a160E20D94Cba0140`](https://gnosisscan.io/address/0xa5CC8a7372a771d24B1Bd55a160E20D94Cba0140) |
| Trade wallet factory | [`0x28e3afBdF711755c4400e3d7F74Df5d3cc9C369C`](https://gnosisscan.io/address/0x28e3afBdF711755c4400e3d7F74Df5d3cc9C369C) |
| Foresight Credits | [`0x09E7014D2c15Eb8C5ee25853FE6842FF5E2c94f9`](https://gnosisscan.io/address/0x09E7014D2c15Eb8C5ee25853FE6842FF5E2c94f9) |
| Credits manager | [`0x17592eFE59a318A6B0AFE32145ee04eAFeeA8A61`](https://gnosisscan.io/address/0x17592eFE59a318A6B0AFE32145ee04eAFeeA8A61) |
| Seer router (split, merge, redeem) | [`0xeC9048b59b3467415b1a38F63416407eA0c70fB8`](https://gnosisscan.io/address/0xeC9048b59b3467415b1a38F63416407eA0c70fB8) |
| Seer conditional router | [`0x774284d5cDFeC3A0a0eBc7283aD4d5b33013c29c`](https://gnosisscan.io/address/0x774284d5cDFeC3A0a0eBc7283aD4d5b33013c29c) |
| Conditional Tokens | [`0xCeAfDD6bc0bEF976fdCd1112955828E00543c0Ce`](https://gnosisscan.io/address/0xCeAfDD6bc0bEF976fdCd1112955828E00543c0Ce) |
| sDAI | [`0xaf204776c7245bF4147c2612BF6e5972Ee483701`](https://gnosisscan.io/address/0xaf204776c7245bF4147c2612BF6e5972Ee483701) |
| sDAI adapter (xDAI in) | [`0xD499b51fcFc66bd31248ef4b28d656d67E591A94`](https://gnosisscan.io/address/0xD499b51fcFc66bd31248ef4b28d656d67E591A94) |
| Swapr router | [`0xfFB643E73f280B97809A8b41f7232AB401a04ee1`](https://gnosisscan.io/address/0xfFB643E73f280B97809A8b41f7232AB401a04ee1) |
| Swapr pool factory | [`0xA0864cCA6E114013AB0e27cbd5B6f4c8947da766`](https://gnosisscan.io/address/0xA0864cCA6E114013AB0e27cbd5B6f4c8947da766) |
| Swapr positions | [`0x91fD594c46D8B01E62dBDeBed2401dde01817834`](https://gnosisscan.io/address/0x91fD594c46D8B01E62dBDeBed2401dde01817834) |
| Reality.eth | [`0xE78996A233895bE74a66F451f1019cA9734205cc`](https://gnosisscan.io/address/0xE78996A233895bE74a66F451f1019cA9734205cc) |
| WXDAI | [`0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d`](https://gnosisscan.io/address/0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d) |

## When the helper blocks

| It says | Do |
|---|---|
| no longer what the user approved | The market or a balance moved, or the wallet sent a transaction. Run the review again, show it, ask again |
| the approved review expired | Same |
| holds …; this needs … | Add money, lower the amount, or pay in the other currency (`--pay xdai`). The user decides |
| the amount is too small | A larger amount, only if the user wants it |
| a TEST session | Tell the user. `--allow-test` only if they insist |
| cannot be traded / no liquidity | Wait, or add liquidity if the user runs the session |
| cannot simulate a sequence (`eth_simulateV1`) | Another RPC. These support it: `https://rpc.gnosischain.com`, `https://gnosis-rpc.publicnode.com`, `https://gnosis.drpc.org`, `https://rpc.gnosis.gateway.fm` |
| two nodes … disagree | One is wrong. Do not sign. Run again without `--rpc-url` |
| no second node answered / does not confirm the session | Try again in a minute |
| its two pools disagree | Someone moved one price. Wait, or leave that item out |
| pools are empty but still hold an old price | Adding liquidity: start at that price if the creator wants it, else use the app |
| holds no money (or less than 1% of what this adds) but keeps the price | Anyone can set that price for next to nothing. Use the app, or leave the item out with `--item-amount '#N=0'` |
| pools hold less than 1% of what this adds | Their price is not a market price: ask the creator for `--start`, as for a new item |
| holds contract code | A Safe or smart account. Before signing, check that nothing went out from it since the review |
| names that look the same | Two items cannot be told apart, by predictors or by answerers. Tell the user; do not predict on them |
| breaks the question Reality.eth asks | The result may go to another item or be invalid. Tell the user; do not put money in |
| answered too soon | Someone has to ask the question again on Reality.eth. Nothing to do here until then |
| the code at … is not the one this skill was checked against | Wrong RPC, or the skill needs an update. Send nothing |
