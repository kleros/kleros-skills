# Creating a session and giving it liquidity

Commands below use `+…` for the full `foresight-create.ts` launch line in
[SKILL.md](../SKILL.md#helper). Nothing in a session can be changed or deleted after it is
created, so settle every line of the review with the user first.

## The draft

One JSON file per session. Every value is quoted text, numbers included.

```json
{
  "question": "Who will be the next president of the Example Cooperative?",
  "pick": "one",
  "items": [
    { "name": "Alice Ng", "details": "Runs the grants programme.", "images": [{ "title": "Alice Ng", "url": "ipfs://<cid>" }] },
    { "name": "Bob Ruiz" }
  ],
  "itemQuestion": "How many paying members will the Example Cooperative have on 31 December 2027 if {item} is elected president?",
  "unit": "members",
  "lowest": "0",
  "highest": "5000",
  "opensForAnswers": "2027-06-30T12:00:00Z",
  "title": "Members in 2027, by president",
  "description": "What the market expects from each candidate.",
  "itemName": "Candidate",
  "itemNamePlural": "Candidates",
  "heroImage": "ipfs://<cid>",
  "icon": "ipfs://<cid>"
}
```

| Field | Meaning |
|---|---|
| `question` | The decision. No double quotes, backslashes, line breaks or square brackets |
| `pick` | `"one"`: exactly one item is chosen. `"several"`: any number can be, and the chosen ones share the payout |
| `items` | 2 to 30 (fewer with long names), each with a `name`. Order is fixed |
| `itemQuestion` | The number asked about each item. `{item}` becomes the item's name; the unit is added at the end in square brackets |
| `unit` | Only the symbol: `%`, `$`, `pts`, `members`. No spaces |
| `lowest`, `highest` | The range. A result at or beyond an end pays that whole side, so leave room on both |
| `opensForAnswers` | UTC. When the decision is known and Reality.eth takes answers |
| `minBond` | Optional, xDAI, `"0.1"` by default: the first bond behind an answer |
| `title`, `description`, `itemName`, `itemNamePlural`, `heroImage`, `icon` | What the app shows. All required; the two images are IPFS links |
| `details` | Optional list of markdown sections about the session |
| `category`, `language` | Optional, `"market"` and `"en_US"` by default |

An item can also have `shownAs` (name in the app), `details` (markdown), up to 4 `images`,
`color` (`#rrggbb`), `token` (up to 26 letters, digits, underscores), and its own `question`,
`lowest`, `highest` and `opensForAnswers`, never earlier than the session's. Most sessions
with a number that is measured later need that last one: the decision in June, the number in
December.

**Good questions** name the source, the unit, the exact time and what happens in odd cases
("if the post is empty, the answer is 0"), so any stranger gives the same answer.

## Steps

1. `+… validate --draft FILE --human` shows what will be on chain, in full. Fix `blocking`
   with the user and read the warnings out.
2. Upload the images with [kleros-ipfs-upload](../../kleros-ipfs-upload/SKILL.md) (one file
   per paid upload, the user approves the cost) and put their links in the draft.
3. `+… validate --draft FILE --metadata-out FILE2` writes the display document. Upload that
   file unchanged.
4. `+… create --draft FILE --metadata-uri ipfs://<cid> --address 0x… --human`. It reads the
   document and every image back from IPFS and refuses to go on if one is missing or
   different. Show the review, ask, then `--approved CODE`.
5. `… receipt --tx HASH` gives the session number. With more than 6 items the first
   transaction only creates the main market: run
   `+… add-items --session ID --draft FILE --address 0x…` for the rest, in batches of 6. Only the
   address that opened the session can. Nobody can trade an item before it exists.
6. `… session --session ID --human` and compare with the draft.

If a send fails or is unclear, check `receipt` before anything else. `create` refuses to make
the same session twice from the same address.

## Groups

The app shows sessions as one group when the same address creates them with the same
`group` in the display document: `"group": {"key": "pnk-price", "title": "PNK price in 2027",
"index": 0, "count": 3}`. `index` counts from 0. Use one for related questions about the
same decision. People can then predict on all of them at once.

A `"several"` decision with too many items for one session is cut into a group with
`+… split-draft --draft FILE --question "Q1" --question "Q2" --out PREFIX`: it writes one draft
per part, with one main question each. A `"one"` decision cannot be cut, since each part would
have its own winner.

## Liquidity

Without it nobody can predict. The creator usually adds it; anyone can.

- `+… add-liquidity --session ID --amount N --start '#0=2500' … --address 0x… [--pay xdai]`.
  Name items by their `#N` from `session`, in single quotes.
  The amount goes to every item in full: half becomes UP and DOWN, half stays as item tokens,
  and together they fill the item's two pools over the whole range.
- `--start` is the opening estimate of an item that has no pool yet. It is the **creator's own
  number**: ask for it. An item that already trades keeps its market price: leave `--start`
  out for it, and ask the user if that price makes sense. Anyone can set it with a small
  trade, and money added at a wrong price goes to whoever corrects it. The helper refuses when
  the item's two pools disagree, when a pool with no money, or less than 1% of what this adds,
  holds a price more than 1% away from the start, or when the market is not where `--start`
  says. Pools that hold less than 1% of what this adds count as empty: `--start` is needed.
- `--item-amount '#1=20'` gives an item less, `=0` leaves it out.
- Creating two pools takes about 15 million gas, close to a whole transaction, so each new
  item is one transaction.
- The positions and the unused tokens stay in the trade wallet. More liquidity means one
  prediction moves the estimate less.

**Taking it out.** `+… remove-liquidity --session ID --address 0x…` (`--item` for one item,
`--holder wallet` for positions held outside the trade wallet). A position worth next to nothing
is left alone (anyone can send one to a wallet), and `redeem` does not count it. Then
`… merge --session ID`
turns complete sets back into sDAI, and `… withdraw` sends it home. What cannot be merged pays
out with `redeem` after the results.

**When.** Do it before `opensForAnswers`. Once the result is known, people trade against the
pools until nothing but losing tokens is left, so the helper refuses to add liquidity from
that date on.

**Empty pools with an old price.** Pools keep their last price after everyone leaves. The
helper shows it and puts the money in there if the creator's `--start` is the same number. For
any other price, use the app.
