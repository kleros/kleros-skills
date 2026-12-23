# Checking a list against the votes

Jurors decide governor cases with the Governor Dispute Guidelines, the policy linked in
the case. Read the current one through the case (`dispute brief` → MetaEvidence →
`fileURI`); a governor can change it. The rules below come from the version in use in
December 2026:
[Governor Dispute Guidelines](https://cdn.kleros.link/ipfs/QmPt2oTHCYZYUShuLxiK4QWH6sXPHjvgXTqMDpCShKogQY/KlerosGovernorPrimaryDocument.pdf).

Use them to show the user how a list compares. The user decides what to do about it, and
in a case the jurors decide which list wins.

## Which votes belong in this session

All of these must hold (all times are UTC):

- The vote passed, and it closed **before** the session started. A vote that closed during
  the session belongs to the next one.
- It sets no enforcement date, or a date before the session started.
- It needs a contract call. A vote on a design or a text needs none.
- It is not enforced yet. If a parameter already has the voted value, no call is due.

The helper checks the first point. For the others, read the vote's full text
(`votes --proposal ID`) and the contract's current value (a block explorer's "Read
contract" page). `votes` also shows which recent lists were approved and how many of
their calls ran: a vote whose call expired is still not enforced.

Watch the winning choice. "Against", "Reject", "Make no changes" or their translations
can win, and a ranked, approval or weighted vote needs its scores read by hand. `submit`
reads a winner as a yes only when it starts with a word such as "Yes", "For", "Accept" or
"Approve"; any other vote waits for the user's check and `--accept-vote`.

Proof of Humanity and UBI decide in stages, and the names change: "Phase 2", "Signalling",
"Consensus Check", "Constitutional Check". An early vote is won by "Pass to phase 3" or
"Pass to Constitutional Check" and approves nothing, even if its text already contains the
contract call. Only the last one, "Phase 3" or "Final Binding Phase", is binding. The helper
blocks a vote won by passing to another stage, and a vote with another early title it knows
until the user confirms it; read the text of the rest.

Some votes are carried out by someone else, such as a multisig that holds a contract's
settings. Their calls do not belong in a governor list: the governor cannot make them, and
a call to an address with no contract does nothing.

## What disqualifies a list

One of these in **any** call is enough to lose, however good the other calls are:

- a target address that is not the contract the vote means (a token instead of its proxy,
  a look-alike address);
- a value that the vote does not call for;
- a parameter that differs from the vote, or a wrong unit (PNK and ETH have 18 decimals);
- data that does not decode cleanly, so the call fails;
- a call no accepted vote asks for, or one whose vote is not due yet;
- part of a change that needs several calls, when the missing part leaves the contract in a
  state contrary to the vote.

A wrong or swapped **title** does not disqualify a list.

## Choosing between lists

1. Remove every disqualified list. If one remains, it wins. If none remains, jurors refuse
   to arbitrate and nothing is approved.
2. Of the rest, the list that fully enforces the most votes wins.
3. Still tied: the list that partly enforces the most votes; with the same number, the one
   that clearly does more of a vote.
4. Still tied: the list submitted first.

So a short, exact list beats a longer one with a single wrong call, and when no vote is
waiting to be enforced the empty list is the exact one.

## What to look at twice

`list` marks these with `!` when it recognises them, by the function's name. A mark does not
prove bad faith, and a call without one is not cleared: every call needs a vote that asks
for it.

- A call that hands over control: changing a governor, controller, owner, arbitrator or
  implementation.
- Money or tokens moved, created or approved for someone else. A call to an address with no
  contract still sends its value.
- The submitter's own address inside a call.
- A call wrapped in another, such as `executeGovernorProposal(address,uint256,bytes)` on
  the court contract: the effect is in the **inner** call. The helper decodes it, or says
  that it could not. Extra bytes at the end do not stop a call from working.
- A target with no code, or a target without verified source. Function names from a public
  signature list are guesses: several functions can share a selector.
- A call to the governor itself. A list can change the governor's own deposit, periods,
  arbitrator or policy, submit another list with the governor's money, or run one.

The simulation shows whether the calls run today, in order, as the governor. It does not
show whether they are what the DAO voted for. A call that "uses up all the gas it is
given" also wastes the gas of whoever executes the list.
