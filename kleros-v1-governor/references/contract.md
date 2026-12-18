# The contract: timing, payouts, limits

KlerosGovernor (V1), Solidity 0.4.26, not a proxy. The Proof of Humanity, UBI, Fork DAO
and Sepolia test governors run the same code; the Kleros DAO governor runs it without
`submitEvidence`. Every amount and duration below is a contract parameter that an
approved list can change: the helper always reads the live value.

## Submission period

- It is open while `now − lastApprovalTime ≤ submissionTimeout + durationOffset`.
  `lastApprovalTime` is the session start. `durationOffset` is set when a list is submitted
  and is then the session's only one: it is the time that had passed by then.
- Withdrawing needs both: at most `withdrawTimeout` seconds since that list was submitted,
  and at most half of `submissionTimeout` since the session started. It frees the
  same list to be submitted again.
- A withdrawal moves the session's last list into the freed position. The helper reads the
  position each time, and the contract checks the list's hash, so the wrong list cannot
  be withdrawn.
- Deposit = `submissionBaseDeposit` + the arbitrator's current `arbitrationCost`. Anything
  above it comes back in the same transaction. If the cost rises before the transaction is
  mined, it fails.

## List format

- Calls are ordered by `keccak256(target, value, data)`, lowest first, and run in that
  order. Nobody can choose another order: calls that depend on each other may need one
  contract call that does both, or separate sessions.
- The list's hash covers targets, values and data, not titles. Two lists with the same
  calls are the same list.
- The description is the titles joined with commas. The empty list has no calls, no
  titles and the hash `0x00…00`.

## Closing and ruling

| When `close` is sent | Result |
|---|---|
| no list | nothing approved, new session starts now |
| one list | approved, deposit returned, new session starts now |
| two or more | dispute created, one ruling option per list: **option = position + 1** |

- Ruling 0 (jurors refuse): nothing is approved, and the deposits become funds the
  governor can spend. No submitter gets a deposit back.
- Otherwise the chosen list is approved and its submitter gets all deposits minus the
  court's cost.
- A new session starts when the ruling is executed on the court contract
  (`executeRuling(disputeID)`). Anyone can do that, usually a keeper bot; this skill does
  not prepare it. `receipt` on that transaction says which list was approved, if any.

## Appeals

- Only between the start and the end of the appeal period. A list the current ruling goes
  against: only in the first half.
- A list needs the appeal cost plus a share of it: `winnerMultiplier` for the winning list,
  `loserMultiplier` for the others, `sharedMultiplier` for all when the current ruling is 0.
- Several people can pay for one list. Anything above what is missing is sent back.
- Two lists fully funded: a new court round starts. **One list fully funded: it wins.**
  None: the jurors' ruling stands. When the court has no higher instance, `appealCost`
  returns an amount nobody can pay: `fund-appeal` says no appeal is possible.
- Payouts after the case (`claim`): a list that was never fully funded in that round, all
  payments back. Fully funded and it won: a share of that round's payments minus the
  appeal cost. Fully funded and it lost to a list that was also fully funded: nothing. If
  the ruling was 0, or the winner had not fully paid that round: a proportional refund.

## Execution

- Possible until `executionTimeout` after the approval. After that the remaining calls can
  never run from that list. A list that changes `executionTimeout` also moves the deadline
  of every list approved before it, its own included.
- A call that hits an invalid opcode uses up 63/64 of the gas left, so later calls can run
  short: leave it out with `--cursor` and `--count`.
- A call is skipped, with the transaction still succeeding, when it fails, when it runs
  out of gas, or when it sends more than the governor can spend at that moment (its
  balance minus deposits and appeal payments it holds).
- The helper takes the gas limit from a simulation in which nothing runs short, adds a
  margin, and checks in a second simulation that the same calls still run with it. It
  stays within 16,777,216 gas, the most a transaction may use (EIP-7825): a list that needs
  more runs in parts.

## The fallback accepts anything

The contract accepts any call it does not recognize and does nothing, so a wrong function
or an old interface looks like a success. `receipt` reports only effects it can prove from
an event or from the contract's state. Deposits and appeal rewards go out with a 2,300-gas
`send` whose failure is ignored: `receipt` says they were sent, not that they arrived.
