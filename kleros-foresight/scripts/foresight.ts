// Kleros Foresight for people who predict: read sessions, prepare predictions,
// manage the trade wallet, redeem. Prepare-only: never signs, sends or reads a key.
import { decodeEventLog, encodeFunctionData, getAddress, keccak256, stringToHex, type Address, type Hex } from "viem";
import {
  READ_CONTRACTS, WALLET_CONTRACTS, TEST_SESSION, balancesView, findItem, fundTradeWallet, holderFlag, itemHoldings, key, loadSessions, newOutput, walletCommand, walletState, walletView,
  APP_URL, APPROVAL_SECONDS, BATCH_BASE_GAS, CHAIN_ID, CREDITS_LEG_GAS, CREDITS_SLIPPAGE_BPS, CliError, DEFAULT_SLIPPAGE_BPS, EXPLORER, HIGH_SLIPPAGE_BPS, TOO_SOON_ANSWER, MAX_QUESTION_CHARS, MAX_TX_GAS, MINT_RATE_MARGIN_BPS, OPTION_GAS, STATUS_NOTES, WAD,
  CREATOR_TEXT, FORMULA_START, adapterAbi, positionOut, allSessions, approve, at, atEstimate, batchTx, conditionalRouterAbi, createExecutorTx, creditsManagerAbi, decodeAny, decodeCall, depositXdaiTx, downEstimate, erc20Abi, estimateForPrice, executorAddress, expiryFor, finish, fmt, fullText, invokedDirectly, isLive, iso, itemPools, itemRef, less, liquidityPositions, loadSession, marketAbi, marketEstimate, maxOf, mergeCalls, minOf, named, near, openChain, parseDecimal, plain, planItem, poolAbi, priceForEstimate, priceFromSqrt, quoted, readText, positionManagerAbi, routerAbi, runCli, same, lookAlike, traps, sessionFactoryAbi, sessionScope, sessionStatus, show, splitCalls, swapCalls, swapKey, swaprRouterAbi, tradeExecutorAbi, tradeExecutorFactoryAbi, transfer, usage, writeNew, wxDaiAbi,
  type WalletState, type Args, type Call, type Chain, type Command, type Flags, type Held, type Item, type ItemPlan, type ItemPools, type Leg, type LiquidityPosition, type Output, type Pool, type Question, type Session, type Side, type Tx,
} from "./lib.ts";
import { APP_HIDDEN_SESSIONS } from "./data.ts";

const marketUrl = (session: { parentMarket: Address }) => `${APP_URL}/market/${session.parentMarket}`;
/// Lists show the start of each question; `session` and the review show more.
const LISTED_QUESTION_CHARS = 300;
const ITEM_QUESTION_CHARS = 2_000;

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
const INVALID_ANSWER = `0x${"f".repeat(64)}`;

/// The answer Reality.eth holds now, in words. Provisional until it is final.
export function answerText(question: Question, kind: { outcomes: readonly string[]; multi: boolean } | { unit: string | null }): string | null {
  if (question.bond === 0n && !question.finalized) return null;
  const answer = question.bestAnswer.toLowerCase();
  if (answer === INVALID_ANSWER) return "invalid";
  if (answer === TOO_SOON_ANSWER) return "answered too soon";
  const value = BigInt(answer);
  if (!("outcomes" in kind)) return `${fmt(value)}${kind.unit ? ` ${plain(kind.unit, 20)}` : ""}`;
  const picked = kind.outcomes.filter((_, index) => (kind.multi ? (value >> BigInt(index)) & 1n : value === BigInt(index)));
  return picked.length > 0 ? picked.map((name) => named(name)).join(", ") : "none of the items";
}
function answerView(question: Question, now: bigint, kind: Parameters<typeof answerText>[1]) {
  const answer = answerText(question, kind);
  const state = question.finalized ? "final" : question.tooSoon ? "answered too soon: someone has to ask it again on Reality.eth (reopenQuestion)" : question.pendingArbitration ? "in Kleros Court" : now < question.opensAt ? "not open yet" : answer === null ? "open, no answer yet" : "answered, can still be challenged";
  return {
    questionId: question.id,
    opensAt: iso(question.opensAt),
    state,
    answer,
    bondXdai: fmt(question.bond),
    minBondXdai: fmt(question.minBond),
    finalAt: !question.finalized && !question.tooSoon && question.bond > 0n && !question.pendingArbitration ? iso(question.finalizesAt) : null,
  };
}

/// A resolved scalar market's value, from the payouts; null when invalid.
function finalValue(item: Item): { invalid: boolean; value: bigint | null } | null {
  if (!item.payouts) return null;
  const [down, up] = item.payouts.numerators;
  return down + up === 0n ? { invalid: true, value: null } : { invalid: false, value: item.lower + (up * (item.upper - item.lower)) / (down + up) };
}
/// Items the resolved decision pays; null while it is open.
function winners(session: Session): { invalid: boolean; items: string[] } | null {
  if (!session.payouts) return null;
  const count = session.outcomes.length;
  return { invalid: session.payouts.numerators[count] > 0n, items: session.outcomes.filter((_, index) => session.payouts!.numerators[index] > 0n).map((name) => plain(name, 120)) };
}

function sessionHeader(session: Session, pools: readonly ItemPools[], now: bigint, listed = false) {
  const status = sessionStatus(session, pools.some((each) => isLive(each.up) || isLive(each.down)), now);
  return {
    id: session.id,
    title: session.metadata?.title ? plain(session.metadata.title, 200) : null,
    question: listed ? plain(session.question, LISTED_QUESTION_CHARS) : fullText(session.question),
    creator: getAddress(session.deployer),
    status,
    statusNote: STATUS_NOTES[status],
    testSession: session.hiddenInApp,
    picks: session.multi ? "several items can be chosen" : "one item is chosen",
    items: session.outcomes.length,
    opensForAnswers: iso(session.reality.opensAt),
    minBondXdai: fmt(session.reality.minBond),
    group: session.metadata?.group ? { title: plain(session.metadata.group.title, 200), key: plain(session.metadata.group.key, 80), part: session.metadata.group.index + 1, of: session.metadata.group.count } : null,
    parentMarket: getAddress(session.parentMarket),
    url: marketUrl(session),
  };
}
/// More than 1% of the range between what the two pools say: worth telling the user.
const farApart = (item: Item, a: bigint, b: bigint) => (maxOf(a, b) - minOf(a, b)) * 100n > item.upper - item.lower;
function itemView(item: Item, pools: ItemPools, now: bigint) {
  const estimate = marketEstimate(item, pools);
  const down = downEstimate(item, pools);
  const result = finalValue(item);
  return {
    index: item.index,
    name: plain(item.label, 200),
    shownAs: item.displayName && item.displayName !== item.label ? plain(item.displayName, 200) : null,
    question: plain(item.question, ITEM_QUESTION_CHARS),
    unit: item.unit ? plain(item.unit, 20) : null,
    lowest: fmt(item.lower),
    highest: fmt(item.upper),
    marketEstimate: estimate === null ? null : near(estimate),
    downPoolEstimate: down === null ? null : near(down),
    poolsDiffer: estimate !== null && down !== null && farApart(item, estimate, down),
    canTrade: isLive(pools.up) && isLive(pools.down),
    answer: answerView(item.reality, now, { unit: item.unit }),
    result: result === null ? null : result.invalid ? "invalid" : fmt(result.value!),
    market: item.market,
  };
}
// ---------------------------------------------------------------------------
// sessions / session / csv
// ---------------------------------------------------------------------------
async function sessionsCommand(args: Args): Promise<Output> {
  const chain = openChain(args);
  const output = newOutput("foresight-sessions", await chain.verify(READ_CONTRACTS));
  const [{ timestamp: now }, all] = await Promise.all([chain.block(), allSessions(chain)]);
  const raws = args.flag("--all") ? all : all.filter((raw) => !APP_HIDDEN_SESSIONS.has(raw.parentMarket.toLowerCase()));
  const hidden = all.length - raws.length;
  const sessions: Session[] = [];
  const unreadable: string[] = [];
  for (let index = 0; index < raws.length; index += 10) {
    const part = await Promise.all(raws.slice(index, index + 10).map((raw) => loadSession(chain, raw).catch((error: unknown) => {
      if (error instanceof CliError && error.kind === "network") throw error;
      unreadable.push(`session ${raw.id}: ${(error as Error).message}`);
      return null;
    })));
    sessions.push(...part.filter((session): session is Session => session !== null));
  }
  output.sessions = await Promise.all(sessions.map(async (session) => sessionHeader(session, await Promise.all(session.items.map((item) => itemPools(chain, item))), now, true)));
  output.total = all.length;
  output.testSessionsHidden = hidden;
  if (unreadable.length > 0) output.warnings.push(`could not read ${unreadable.length} session(s): ${unreadable.join("; ")}`);
  if (hidden > 0) output.warnings.push(`${hidden} test sessions the app hides are left out (--all shows them). A newer test session may still be listed: check its question.`);
  output.warnings.push(CREATOR_TEXT);
  return output;
}

async function sessionCommand(args: Args): Promise<Output> {
  const chain = openChain(args);
  const output = newOutput("foresight-session", await chain.verify(READ_CONTRACTS));
  const [{ timestamp: now }, [session]] = await Promise.all([chain.block(), loadSessions(args, chain)]);
  const pools = await Promise.all(session.items.map((item) => itemPools(chain, item)));
  output.session = sessionHeader(session, pools, now);
  output.decision = { answer: answerView(session.reality, now, { outcomes: session.outcomes, multi: session.multi }), result: winners(session) };
  output.items = session.items.map((item, index) => itemView(item, pools[index], now));
  if (session.hiddenInApp) output.warnings.push(TEST_SESSION(session.id));
  if (session.metadataError) output.warnings.push(`the display text on IPFS could not be read (${plain(session.metadataError, 200)}); names here come from the contracts.`);
  const caught = traps(session);
  output.warnings.push(...caught.whole, ...[...caught.items.values()].flat().filter((problem, index, all) => all.indexOf(problem) === index));
  for (const item of session.items) if (item.reality.opensAt < session.reality.opensAt) output.warnings.push(`${itemRef(item)}: its question opens for answers on ${iso(item.reality.opensAt)}, before the decision's: it can be answered before anyone knows whether the item is chosen.`);
  if (session.items.some((item) => item.question.length > ITEM_QUESTION_CHARS)) output.warnings.push(`some item questions are cut at ${ITEM_QUESTION_CHARS} characters here; predict shows the whole question of each item it trades, and so does the session page.`);
  output.warnings.push(CREATOR_TEXT);
  return output;
}

const CSV_BOM = "﻿";
/// A spreadsheet would run a name starting with one of these; an apostrophe makes it text, as the app writes it.
const csvCell = (text: string) => {
  const safe = FORMULA_START.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
/// The name the app shows, or the item's number when that name would not lead back to this
/// item alone, holds characters a spreadsheet hides, or looks like another item's name.
export const csvName = (session: Session, item: Item) => {
  const name = item.displayName ?? item.label;
  const alike = session.items.some((other) => other.index !== item.index && [other.label, other.displayName].some((each) => each !== null && lookAlike(each, name)));
  // Read back as written (with the apostrophe before a formula) and as a spreadsheet may save it (without).
  const cell = FORMULA_START.test(name) ? `'${name}` : name;
  try {
    if (!alike && plain(name, Number.MAX_SAFE_INTEGER) === name && [cell, name].every((form) => findItem(session, form).index === item.index)) return name;
  } catch { /* two items answer to it */ }
  return `#${item.index}`;
};

async function csvCommand(args: Args): Promise<Output> {
  const chain = openChain(args);
  const output = newOutput("foresight-csv", await chain.verify(READ_CONTRACTS));
  const sessions = await loadSessions(args, chain);
  const grouped = sessions.length > 1;
  const rows = sessions.flatMap((session) => session.items.map((item) => [...(grouped ? [questionCell(session, sessions)] : []), csvName(session, item), ""].map(csvCell).join(",")));
  const file = args.need("--out");
  await writeNew(file, `${CSV_BOM}${[grouped ? "question,name,estimate" : "name,estimate", ...rows].join("\n")}\n`);
  output.file = file;
  output.rows = rows.length;
  output.items = sessions.flatMap((session) => session.items.map((item) => ({ session: session.id, row: plain(csvName(session, item), 80), item: plain(item.label, 80), unit: item.unit ? plain(item.unit, 20) : null, lowest: fmt(item.lower), highest: fmt(item.upper) })));
  output.warnings.push(CREATOR_TEXT);
  output.nextStep = "The file holds only names, so tell the user each item's unit and range. They write their own plain numbers (300000, not 300k) in the estimate column; an empty cell leaves that item alone. Then run predict with --csv.";
  return output;
}
const questionCell = (session: Session, all: readonly Session[]) =>
  all.filter((each) => key(each.question) === key(session.question)).length > 1 ? `${session.question.trim()} (${session.parentMarket})` : session.question;

// ---------------------------------------------------------------------------
// Estimates: from flags or a CSV, always the user's own numbers
// ---------------------------------------------------------------------------
export type Estimate = { session: bigint; item: number; value: bigint };

/// RFC 4180 rows: quoted cells may hold commas, newlines and doubled quotes.
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const body = text.replace(/^﻿/, "");
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (body[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; } else if (char === "\n" || char === "\r") {
      if (char === "\r" && body[i + 1] === "\n") i += 1;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (quoted) throw new Error("a quote is left open in the CSV");
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows.filter((cells) => cells.some((each) => each.trim() !== ""));
}

function estimateFor(session: Session, item: Item, raw: string, where: string): Estimate {
  const value = parseDecimal(raw, `${where}: the estimate for ${named(item.label, 80)}`);
  if (value < item.lower || value > item.upper) throw new Error(`${where}: ${named(item.label, 80)} takes ${fmt(item.lower)} to ${fmt(item.upper)}${item.unit ? ` ${plain(item.unit, 20)}` : ""}, not ${raw}`);
  return { session: session.id, item: item.index, value };
}

export function estimatesFromFlags(sessions: readonly Session[], flags: readonly string[]): Estimate[] {
  return flags.map((raw) => {
    const where = `--estimate ${JSON.stringify(plain(raw, 120))}`;
    const cut = raw.lastIndexOf("=");
    if (cut < 1) throw new Error(`${where} must be '#<index>=<number>', for example '#2=300000'`);
    let name = raw.slice(0, cut);
    let session = sessions[0];
    if (sessions.length > 1) {
      const prefix = /^(\d{1,9})\/(.+)$/s.exec(name);
      const named = prefix && sessions.find((each) => each.id === BigInt(prefix[1]));
      if (!named) throw new Error(`${where}: with several sessions, start with the session, for example '${sessions[0].id}/#2=300000'`);
      session = named;
      name = prefix![2];
    }
    return estimateFor(session, findItem(session, name), raw.slice(cut + 1).trim(), where);
  });
}

export function estimatesFromCsv(sessions: readonly Session[], text: string): Estimate[] {
  const [header, ...rows] = csvRows(text);
  const columns = (header ?? []).map(key);
  const grouped = columns.includes("question");
  const wanted = grouped ? ["question", "name", "estimate"] : ["name", "estimate"];
  if (columns.length !== wanted.length || !wanted.every((column) => columns.includes(column))) throw new Error(`the first row of the CSV must be ${sessions.length > 1 ? "question,name,estimate" : "name,estimate"}`);
  if (!grouped && sessions.length > 1) throw new Error("with several sessions the CSV needs a question column: question,name,estimate");
  if (rows.length === 0) throw new Error("the CSV has no rows under the header");
  return rows.flatMap((cells, index): Estimate[] => {
    const where = `row ${index + 2}`;
    if (cells.length !== columns.length) throw new Error(`${where} has ${cells.length} cells; it needs ${columns.length}`);
    const cell = (column: string) => cells[columns.indexOf(column)].trim();
    let session = sessions[0];
    if (grouped) {
      const text = key(cell("question")).replace(/^'/, "");
      const found = sessions.filter((each) => [key(each.question), key(`${each.question.trim()} (${each.parentMarket})`)].includes(text));
      if (found.length !== 1) throw new Error(`${where}: ${found.length === 0 ? "no session here asks" : "several sessions ask"} ${JSON.stringify(plain(cell("question"), 160))}`);
      session = found[0];
    }
    if (cell("name") === "") throw new Error(`${where}: the name is missing`);
    let item: Item;
    try {
      item = findItem(session, cell("name"));
    } catch (error) {
      throw new Error(`${where}: ${(error as Error).message}`);
    }
    return cell("estimate") === "" ? [] : [estimateFor(session, item, cell("estimate"), where)];
  });
}

// ---------------------------------------------------------------------------
// positions
// ---------------------------------------------------------------------------
async function positionsCommand(args: Args): Promise<Output> {
  const chain = openChain(args);
  const owner = args.address("--address")!;
  const output = newOutput("foresight-positions", await chain.verify([...READ_CONTRACTS, ...WALLET_CONTRACTS, "positionManager"]));
  const state = await walletState(chain, owner);
  const { timestamp: now } = await chain.block();
  // Anyone can send tokens to a wallet, so a scan can turn up sessions the user never joined.
  const chosen = args.has("--session");
  const all = chosen ? [] : await allSessions(chain);
  const scanned = all.filter((raw) => args.flag("--all") || !APP_HIDDEN_SESSIONS.has(raw.parentMarket.toLowerCase()));
  const unreadable: string[] = [];
  const sessions = chosen ? await loadSessions(args, chain) : (await Promise.all(scanned.map((raw) => loadSession(chain, raw, { metadata: false }).catch((error: unknown) => {
    if (error instanceof CliError && error.kind === "network") throw error;
    unreadable.push(`session ${raw.id}: ${plain((error as Error).message, 200)}`);
    return null;
  })))).filter((session): session is Session => session !== null);
  const found = await Promise.all(sessions.map(async (session) => {
    const tokens = new Set(sessionScope([session], { owner, executor: state.executor }).tokens);
    const holders = await Promise.all(([["trade wallet", state.executor], ["own wallet", owner]] as const).map(async ([where, holder]) => {
      const [parentInvalid, items, positions] = await Promise.all([
        chain.balance(session.parentTokens.at(-1)!, holder),
        Promise.all(session.items.map((item) => itemHoldings(chain, item, holder))),
        liquidityPositions(chain, holder, tokens),
      ]);
      const held = items.map((h, index) => ({ index, item: plain(session.items[index].label, 200), itemTokens: fmt(h.underlying), up: fmt(h.up), down: fmt(h.down), invalid: fmt(h.invalid) })).filter((h) => [h.itemTokens, h.up, h.down, h.invalid].some((value) => value !== "0"));
      return held.length > 0 || parentInvalid > 0n || positions.length > 0 ? { where, holder, items: held, sessionInvalid: fmt(parentInvalid), liquidityPositions: positions.length } : null;
    }));
    const kept = holders.filter((each) => each !== null);
    return kept.length === 0 ? null : { session: session.id, question: chosen ? fullText(session.question) : plain(session.question, LISTED_QUESTION_CHARS), creator: getAddress(session.deployer), testSession: session.hiddenInApp, status: sessionStatus(session, true, now) === "resolved" ? "resolved" : "not resolved", holdings: kept };
  }));
  if (unreadable.length > 0) output.warnings.push(`could not read ${unreadable.length} session(s), so their tokens are not counted: ${unreadable.join("; ")}`);
  if (!chosen && all.length > scanned.length) output.warnings.push(`${all.length - scanned.length} test sessions the app hides were not scanned (--all scans them).`);
  if (!chosen) output.warnings.push("Anyone can send tokens to a wallet: a session listed here may be one the user never joined. Check its question before acting on it.");
  output.warnings.push(CREATOR_TEXT);
  output.address = owner;
  output.tradeWallet = walletView(state);
  output.balances = { ownWallet: balancesView(state.own), tradeWallet: balancesView(state.trade) };
  output.positions = found.filter((each) => each !== null);
  if (found.some((each) => each?.status === "resolved")) output.nextStep = "A resolved session may have something to redeem: run redeem --session <id>.";
  return output;
}

// ---------------------------------------------------------------------------
// predict
// ---------------------------------------------------------------------------
/// A stand-in sender for a quote without an address. It holds nothing; the simulation gives it play money.
const QUOTE_ACCOUNT = getAddress(`0x${keccak256(stringToHex("kleros-foresight quote account")).slice(-40)}`);

const itemsPerBatch = (gasLimit: bigint, credits: boolean) => {
  const room = minOf(gasLimit / 2n, MAX_TX_GAS) - BATCH_BASE_GAS - (credits ? CREDITS_LEG_GAS : 0n);
  return room < OPTION_GAS ? 1 : Number(room / OPTION_GAS);
};
const chunk = <T,>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

/// One equal share per session, the remainder to the first; credits fill the shares in order.
export function shareOut(cash: bigint, credits: bigint, sessions: number | bigint): { cash: bigint; credits: bigint }[] {
  const total = cash + credits;
  let left = credits;
  return Array.from({ length: Number(sessions) }, (_, index) => {
    const share = total / BigInt(sessions) + (index === 0 ? total % BigInt(sessions) : 0n);
    const spend = minOf(left, share);
    left -= spend;
    return { cash: share - spend, credits: spend };
  });
}

/// Credits buy WXDAI through their manager, which the trade wallet unwraps and splits at the session as xDAI.
/// The floor is held to sDAI's own value; what the swap pays above it stays in the trade wallet as WXDAI.
async function creditsLeg(chain: Chain, amount: bigint, slippageBps: bigint, executor: Address, parentMarket: Address, deadline: bigint): Promise<{ calls: Call[]; minted: bigint; floor: bigint }> {
  const floor = less(await chain.xDaiFor(amount), slippageBps);
  const minted = less(await chain.sDaiFor(floor), MINT_RATE_MARGIN_BPS);
  const swap = encodeFunctionData({ abi: swaprRouterAbi, functionName: "exactInputSingle", args: [{ tokenIn: at("sDai"), tokenOut: at("wxDai"), recipient: executor, deadline, amountIn: amount, amountOutMinimum: floor, limitSqrtPrice: 0n }] });
  return {
    minted,
    floor,
    calls: [
      { to: at("creditsManager"), data: encodeFunctionData({ abi: creditsManagerAbi, functionName: "execute", args: [at("swaprRouter"), swap, amount, at("wxDai")] }) },
      { to: at("wxDai"), data: encodeFunctionData({ abi: wxDaiAbi, functionName: "withdraw", args: [floor] }) },
      { to: at("gnosisRouter"), value: floor, data: encodeFunctionData({ abi: routerAbi, functionName: "splitFromBase", args: [parentMarket] }) },
    ],
  };
}

function itemCalls(item: Item, plan: ItemPlan, executor: Address, deadline: bigint): Call[] {
  return [
    ...(plan.split > 0n ? splitCalls(item.market, item.underlying, plan.split) : []),
    ...plan.sells.flatMap((leg) => swapCalls(item.tokens[leg.side], item.underlying, executor, leg, deadline)),
    ...(plan.merge > 0n ? mergeCalls(item.market, [item.tokens.down, item.tokens.up, item.tokens.invalid], plan.merge) : []),
    ...plan.buys.flatMap((leg) => swapCalls(item.underlying, item.tokens[leg.side], executor, leg, deadline)),
  ];
}

async function predict(args: Args): Promise<Output> {
  const owner = args.address("--address") ?? QUOTE_ACCOUNT;
  const quoteOnly = !args.has("--address");
  const pay = args.get("--pay") ?? "sdai";
  if (pay !== "sdai" && pay !== "xdai") throw new CliError("--pay is sdai or xdai (for Foresight Credits use --credits <amount>)", "usage");
  const amount = args.amount("--amount") ?? 0n;
  const credits = args.amount("--credits") ?? 0n;
  const slippage = args.bps("--slippage", DEFAULT_SLIPPAGE_BPS);
  const creditsSlippage = args.bps("--credits-slippage", CREDITS_SLIPPAGE_BPS);
  const approved = args.approved;
  if (quoteOnly && (approved || credits > 0n)) throw new CliError("--address is required with --approved or --credits", "usage");
  if (quoteOnly && amount === 0n) throw new CliError("--amount is required for a quote without --address", "usage");
  if (args.has("--csv") === args.has("--estimate")) throw new CliError("give the user's estimates with --estimate '#<index>=<number>' (repeatable) or with --csv <file>", "usage");
  const csv = args.has("--csv") ? await readText(args.need("--csv"), "CSV") : undefined;

  const chain = openChain(args);
  const output = newOutput("foresight-predict", await chain.verify([...READ_CONTRACTS, ...WALLET_CONTRACTS, "gnosisRouter", "swaprRouter", "sDaiAdapter", ...(credits > 0n ? ["creditsManager" as const] : [])]));
  const { blocking, warnings } = output;
  const [block, sessions, state] = await Promise.all([chain.block(), loadSessions(args, chain), walletState(chain, owner)]);
  const estimates = csv === undefined ? estimatesFromFlags(sessions, args.list("--estimate")) : estimatesFromCsv(sessions, csv);
  if (estimates.length === 0) throw new Error("there is no estimate to predict with: every estimate cell is empty");
  const seen = new Set<string>();
  for (const { session, item } of estimates) {
    if (seen.has(`${session}/${item}`)) throw new Error(`session ${session} has two estimates for the same item: ${itemRef(sessions.find((s) => s.id === session)!.items[item])}`);
    seen.add(`${session}/${item}`);
  }
  const now = block.timestamp;
  const expiresAt = expiryFor(approved, block);
  if (slippage > HIGH_SLIPPAGE_BPS) warnings.push(`the slippage is ${Number(slippage) / 100}%: each trade may pay that much less than the market price. 1% is the default.`);

  // -- sessions and markets ---------------------------------------------------
  const active = sessions.filter((session) => estimates.some((each) => each.session === session.id));
  for (const session of sessions) if (!active.includes(session)) warnings.push(`session ${session.id} has no estimate, so it gets nothing.`);
  const trapped = new Map(active.map((session) => [session.id, traps(session)]));
  for (const session of active) {
    blocking.push(...trapped.get(session.id)!.whole);
    if (session.hiddenInApp) {
      warnings.unshift(TEST_SESSION(session.id));
      if (!args.flag("--allow-test")) blocking.push(`${TEST_SESSION(session.id)} Only if the user really wants to use it, add --allow-test.`);
    }
    if ([session.question, ...session.items.map((item) => item.question)].some((text) => text.length > MAX_QUESTION_CHARS)) blocking.push(`session ${session.id} has a question too long to show in full (over ${MAX_QUESTION_CHARS} characters). Do not predict on rules nobody can read here.`);
    if (session.multi) warnings.push(`several items can be chosen in session ${session.id}: each pays the amounts shown here divided by the number of chosen items.`);
    if (session.payouts) blocking.push(`session ${session.id} is resolved: its decision is final. Nothing to predict; run redeem if the user holds something.`);
    else if (session.completedAt === 0n) blocking.push(`session ${session.id} is not complete: ${STATUS_NOTES.incomplete}.`);
    else if (session.reality.finalized) blocking.push(`session ${session.id}'s decision already has a final answer (${answerText(session.reality, session)}). Predicting now only loses money to people who know it.`);
    else if (now >= session.reality.opensAt) warnings.push(`session ${session.id}'s decision has been open for answers since ${iso(session.reality.opensAt)}${session.reality.bond > 0n ? ` and its current answer is "${answerText(session.reality, session)}"` : ""}. The result may already be known.`);
  }

  // -- funding ----------------------------------------------------------------
  // A quote has no wallet to pay from, so its play money comes in as xDAI.
  const funds = await fundTradeWallet(chain, state, quoteOnly ? "xdai" : pay, quoteOnly && pay === "sdai" ? ((await chain.xDaiFor(amount)) * 10_002n) / 10_000n : amount);
  const { txs: funding, addedXdai, fromTradeWallet } = funds;
  const cash = quoteOnly && pay === "sdai" ? amount : funds.cash;
  blocking.push(...funds.blocking);
  const creditsToMove = maxOf(credits - state.trade.credits, 0n);
  if (creditsToMove > 0n) {
    if (state.own.credits < creditsToMove) blocking.push(`${owner} and its trade wallet hold ${show(state.own.credits + state.trade.credits)} Foresight Credits, not ${fmt(credits)}.`);
    funding.push({ label: `Move ${fmt(creditsToMove)} Foresight Credits to your trade wallet`, ...transfer(at("credits"), state.executor, creditsToMove) });
  }
  if (credits > 0n && (await chain.balance(at("sDai"), at("creditsManager"))) < credits) blocking.push("the credits contract does not hold enough to honour these credits right now.");

  // -- trades -----------------------------------------------------------------
  const views = new Map(await Promise.all(estimates.map(async (each) => {
    const item = active.find(({ id }) => id === each.session)!.items[each.item];
    const targetWad = priceForEstimate(each.value, item.lower, item.upper);
    const [pools, held] = await Promise.all([itemPools(chain, item, targetWad), itemHoldings(chain, item, state.executor)]);
    return [each, { targetWad, pools, held, settled: isLive(pools.up) && isLive(pools.down) && atEstimate(pools as Record<Side, Pool>, targetWad) }] as const;
  })));
  // A session whose market already sits at every estimate trades nothing, so it gets no share.
  const funded = active.filter(({ id }) => estimates.some((each) => each.session === id && !views.get(each)!.settled));
  for (const session of active) if (active.length > 1 && funded.length > 0 && !funded.includes(session)) warnings.push(`the market already sits at every estimate given for session ${session.id}, so it gets no money.`);
  const paid = shareOut(cash, credits, maxOf(BigInt(funded.length), 1n));
  const shares = active.map((session) => (funded.includes(session) ? paid[funded.indexOf(session)] : { cash: 0n, credits: 0n }));
  const trades: Trade[] = [];
  const batches: Tx[] = [];
  let creditsFloor = 0n;
  for (const [position, session] of active.entries()) {
    const share = shares[position];
    const leg = share.credits > 0n ? await creditsLeg(chain, share.credits, creditsSlippage, state.executor, session.parentMarket, expiresAt) : null;
    creditsFloor += leg?.floor ?? 0n;
    const perItem = share.cash + (leg?.minted ?? 0n);
    const planned = estimates.filter((each) => each.session === session.id).map((each): Trade | null => {
      const { value } = each;
      const item = session.items[each.item];
      const { targetWad, pools, held } = views.get(each)!;
      const name = itemRef(item);
      blocking.push(...(trapped.get(session.id)!.items.get(item.index) ?? []));
      if (item.reality.opensAt < session.reality.opensAt) warnings.push(`${name}'s question opens for answers on ${iso(item.reality.opensAt)}, before the decision's: it can be answered before anyone knows whether the item is chosen.`);
      if (item.payouts || item.reality.finalized) blocking.push(`${name} already has a final answer.`);
      else if (now >= item.reality.opensAt) warnings.push(`${name}'s question has been open for answers since ${iso(item.reality.opensAt)}${item.reality.bond > 0n ? ` and its current answer is ${answerText(item.reality, item)}` : ""}.`);
      if (!isLive(pools.up) || !isLive(pools.down)) {
        blocking.push(`${name} in session ${session.id} cannot be traded: ${pools.up || pools.down ? "its markets have no trading money" : "it has no market yet"}.`);
        return null;
      }
      const both = pools as Record<Side, Pool>;
      const plan = planItem({ pools: both, targetWad, held, split: held.underlying + perItem, slippageBps: slippage });
      const before = marketEstimate(item, pools)!;
      if (plan.atEstimate) warnings.push(`the market already sits at the estimate for ${name}, so nothing is traded there.`);
      else if (plan.sells.length === 0 && plan.buys.length === 0) warnings.push(`nothing is traded on ${name}: every trade there would be under 0.01 token. It needs a larger amount.`);
      return { session, item, value, pools: both, plan, before, held, added: perItem, batch: -1 };
    });
    const moved = planned.filter((each): each is NonNullable<typeof each> => each !== null && (each.plan.sells.length > 0 || each.plan.buys.length > 0));
    for (const [index, group] of chunk(moved, itemsPerBatch(block.gasLimit, leg !== null)).entries()) {
      const calls = [
        ...(index === 0 ? [...(leg?.calls ?? []), ...(share.cash > 0n ? splitCalls(session.parentMarket, at("sDai"), share.cash) : [])] : []),
        ...group.flatMap(({ item, plan }) => itemCalls(item, plan, state.executor, expiresAt)),
      ];
      for (const each of group) each.batch = batches.length;
      batches.push(batchTx(state.executor, calls, `Place your prediction on ${group.map(({ item }) => itemRef(item)).join(", ")}`));
    }
    if (moved.length === 0 && share.cash > 0n && active.length > 1) warnings.push(`session ${session.id} trades nothing, so its share of ${fmt(share.cash)} sDAI stays in the trade wallet.`);
    trades.push(...moved);
  }
  if (batches.length === 0 && blocking.length === 0) blocking.push(funded.length === 0 ? "the market already sits at every estimate given, so there is nothing to trade." : "the amount is too small: every trade would be under 0.01 token. A larger amount, only if the user wants it.");

  output.quoteOnly = quoteOnly;
  output.tradeWallet = quoteOnly ? null : walletView(state);
  output.funding = {
    inPrediction: `${fmt(cash)} sDAI${credits > 0n ? ` + ${fmt(credits)} Foresight Credits` : ""}`,
    fromTradeWallet: `${fmt(fromTradeWallet)} sDAI`,
    fromOwnWallet: quoteOnly ? `${fmt(amount)} ${pay === "sdai" ? "sDAI" : "xDAI"}` : funds.fromOwnWallet,
    ...(credits > 0n ? { creditsBuyAtLeast: `${fmt(creditsFloor)} xDAI` } : {}),
    ...(funded.length > 1 ? { split: `equally over ${funded.length} sessions` } : {}),
  };
  output.slippagePercent = Number(slippage) / 100;
  output.sessions = active.map((session) => ({ id: session.id, title: session.metadata?.title ? plain(session.metadata.title, 200) : null, question: fullText(session.question), creator: getAddress(session.deployer), testSession: session.hiddenInApp, opensForAnswers: iso(session.reality.opensAt), minBondXdai: fmt(session.reality.minBond), url: marketUrl(session) }));
  warnings.push(CREATOR_TEXT);

  // -- review -----------------------------------------------------------------
  const txs = [...funding, ...batches];
  const reads = trades.flatMap(({ item, pools }): Call[] => [
    ...[pools.up, pools.down].map(({ address }) => ({ to: address, data: encodeFunctionData({ abi: poolAbi, functionName: "globalState" }) })),
    ...[item.tokens.up, item.tokens.down, item.tokens.invalid, item.underlying].map((token) => ({ to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [state.executor] }) })),
  ]);
  const scope = sessionScope(active, state, {
    swaps: new Set(trades.flatMap(({ item, plan }) => [
      ...plan.sells.map((leg) => swapKey(item.tokens[leg.side], item.underlying, leg)),
      ...plan.buys.map((leg) => swapKey(item.underlying, item.tokens[leg.side], leg)),
    ])),
  });
  /// What the simulation says each trade did, and the two warnings every answer carries.
  const report = (sim: Awaited<ReturnType<Chain["simulate"]>> | null) => {
    if (sim) {
      const items = tradeViews(trades, sim.txs.slice(funding.length), sim.reads, state.executor);
      output.items = items;
      for (const { index, item, ifChosenPays } of items) if (ifChosenPays?.againstNotTrading.startsWith("-")) warnings.push(`#${index} ${named(item)}: at the user's own estimate this trade pays ${ifChosenPays.againstNotTrading.slice(1)} LESS than keeping the item tokens untouched. The estimate is so close to the market that the pools' fees cost more than it can gain.`);
      for (const [position, { index, item, stopsShort, holdAfter }] of items.entries()) {
        if (stopsShort && parseDecimal(holdAfter!.itemTokens, "left over") * 5n > trades[position].added + trades[position].held.underlying) warnings.push(`#${index} ${named(item)}: the sales leave ${show(parseDecimal(holdAfter!.itemTokens, "left over"), 2)} item tokens free. Once this is confirmed, the same command without --amount uses them to get closer to the estimate.`);
      }
      // Every item's tokens left over in equal number are money no trade could use.
      const spare = items.every((item) => item.holdAfter) && items.every((item) => item.reachesYourEstimate) ? minOf(...items.map((item) => parseDecimal(item.holdAfter!.itemTokens, "left over"))) : 0n;
      if (amount + credits > 0n && spare * 5n > cash) warnings.push(`the estimates are reached with less: about ${show(spare, 2)} sDAI of this is used by no trade. A smaller amount does the same, or merge turns the rest back into sDAI later.`);
    }
    warnings.push("The whole amount can be lost. What is not traded stays in the trade wallet as item tokens and pays out if that item is chosen.");
  };
  if (quoteOnly) {
    if (blocking.length === 0) {
      const sim = await chain.simulate(owner, txs, reads, addedXdai + WAD * 10n);
      const failed = sim.txs.findIndex((call) => !call.ok);
      if (failed !== -1) blocking.push(`simulation: step ${failed + 1} (${txs[failed].label}) would fail: ${sim.txs[failed].error}`);
      report(sim);
    }
    output.ok = blocking.length === 0;
    output.nextStep = "QUOTE ONLY. Add --address <the user's wallet> for a review the user can approve.";
    return output;
  }
  if (batches.length === 0) {
    output.ok = false;
    return output;
  }
  const { sim } = await finish({ chain, output, from: owner, txs, scope, block, expiresAt, approved, reads });
  report(sim);
  return output;
}

/// What each trade really did in the simulation, read from the pools' own Swap events.
type Trade = { session: Session; item: Item; value: bigint; pools: Record<Side, Pool>; plan: ItemPlan; before: bigint; held: Held & { underlying: bigint }; added: bigint; batch: number };
function tradeViews(trades: readonly Trade[], sims: { ok: boolean; logs: { address: Address; topics: any; data: Hex }[] }[], reads: { ok: boolean; returnData: Hex }[], executor: Address) {
  return trades.map(({ session, item, value, pools, plan, before, held: had, added, batch }, index) => {
    const unit = item.unit ? ` ${plain(item.unit, 20)}` : "";
    const [state, downState, up, down, invalid, underlying] = reads.slice(index * 6, index * 6 + 6);
    const number = (call: { ok: boolean; returnData: Hex } | undefined) => (call?.ok && call.returnData.length >= 66 ? BigInt(call.returnData.slice(0, 66)) : null);
    const simulated = sims[batch]?.ok === true && (number(state) ?? 0n) > 0n && (number(downState) ?? 0n) > 0n;
    const leg = (kind: "sell" | "buy", each: Leg) => {
      const pool = pools[each.side];
      const log = sims[batch]?.logs.find((entry) => same(entry.address, pool.address) && isSwapOf(entry, executor));
      const amounts = log ? decodeEventLog({ abi: poolAbi, eventName: "Swap", data: log.data, topics: log.topics }).args : null;
      const [outcome, other] = amounts ? (pool.outcomeIsToken0 ? [amounts.amount0, amounts.amount1] : [amounts.amount1, amounts.amount0]) : [null, null];
      const abs = (n: bigint) => (n < 0n ? -n : n);
      const [spent, got] = kind === "sell" ? [outcome, other] : [other, outcome];
      const names = kind === "sell" ? [each.side.toUpperCase(), "item tokens"] : ["item tokens", each.side.toUpperCase()];
      return { [kind]: each.side.toUpperCase(), spends: spent === null ? null : `${show(abs(spent))} ${names[0]}`, gets: got === null ? null : `${show(abs(got))} ${names[1]}`, atLeast: `${show(each.minOut)} ${names[1]}` };
    };
    const after = simulated ? estimateForPrice(priceFromSqrt(number(state)!, pools.up.outcomeIsToken0), item.lower, item.upper) : null;
    const downAfter = simulated ? estimateForPrice(WAD - minOf(WAD, priceFromSqrt(number(downState)!, pools.down.outcomeIsToken0)), item.lower, item.upper) : null;
    const downBefore = downEstimate(item, pools)!;
    const held = simulated ? { up: number(up)!, down: number(down)!, invalid: number(invalid)!, item: number(underlying)! } : null;
    const worth = (h: { up: bigint; down: bigint; item: bigint }, estimate: bigint) => {
      const price = ((estimate - item.lower) * WAD) / (item.upper - item.lower);
      return h.item + (h.up * price + h.down * (WAD - price)) / WAD;
    };
    const payout = (estimate: bigint) => `${show(worth(held!, estimate), 4)} sDAI`;
    // Against leaving the new item tokens, and what was held, as they were.
    const gain = held && worth(held, value) - worth({ up: had.up, down: had.down, item: had.underlying + added }, value);
    const tolerance = (item.upper - item.lower) / 1_000n;
    const reaches = (side: Side, at: bigint) => maxOf(at, value) - minOf(at, value) <= tolerance || plan.done.includes(side);
    const short = after === null ? [] : ([["UP", "up", after], ["DOWN", "down", downAfter!]] as const).filter(([, side, at]) => !reaches(side, at)).map(([pool, , at]) => [pool, at] as const);
    return {
      session: session.id,
      index: item.index,
      item: plain(item.label, 200),
      shownAs: item.displayName && item.displayName !== item.label ? plain(item.displayName, 200) : null,
      question: fullText(item.question),
      opensForAnswers: iso(item.reality.opensAt),
      minBondXdai: fmt(item.reality.minBond),
      scale: `${fmt(item.lower)} to ${fmt(item.upper)}${unit}`,
      yourEstimate: `${fmt(value)}${unit}`,
      marketNow: `${near(before)}${unit}`,
      marketAfter: after === null ? null : `${near(after)}${unit}`,
      downPool: { now: `${near(downBefore)}${unit}`, after: downAfter === null ? null : `${near(downAfter)}${unit}`, differs: farApart(item, before, downBefore) },
      reachesYourEstimate: after === null ? null : short.length === 0,
      ...(short.length > 0 ? { stopsShort: `the amount runs out first: ${short.map(([pool, at]) => `its ${pool} pool stops at ${near(at)}${unit}`).join(", ")}` } : {}),
      trades: [...plan.sells.map((each) => leg("sell", each)), ...plan.buys.map((each) => leg("buy", each))],
      holdAfter: held && { UP: fmt(held.up), DOWN: fmt(held.down), itemTokens: fmt(held.item), invalid: fmt(held.invalid) },
      ifChosenPays: held && { atYourEstimate: payout(value), atLowest: payout(item.lower), atHighest: payout(item.upper), againstNotTrading: `${gain! <= -(10n ** 14n) ? "-" : ""}${show(gain! < 0n ? -gain! : gain!, 4)} sDAI`, paysMoreWhen: held.up > held.down ? "the result is higher" : held.up < held.down ? "the result is lower" : null },
    };
  });
}
const isSwapOf = (log: { topics: any; data: Hex }, executor: Address) => {
  try {
    return same(decodeEventLog({ abi: poolAbi, eventName: "Swap", data: log.data, topics: log.topics }).args.recipient, executor);
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Trade wallet: create, deposit, withdraw, split, merge
// ---------------------------------------------------------------------------
const noSession = (state: WalletState) => sessionScope([], state);

async function walletCreate(args: Args): Promise<Output> {
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-wallet-create", []);
  if (state.deployed) {
    output.nextStep = "This address already has its trade wallet. Nothing to do.";
    return output;
  }
  return (await finish({ chain, output, from: owner, txs: [createExecutorTx()], scope: noSession(state), block, expiresAt, approved })).output;
}

async function deposit(args: Args): Promise<Output> {
  const amount = args.amount("--amount")!;
  const token = args.need("--token");
  if (!["sdai", "xdai", "credits"].includes(token)) throw new CliError("--token is sdai, xdai (becomes sDAI) or credits", "usage");
  if (amount === 0n) throw new CliError("--amount must be above zero", "usage");
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-deposit", ["sDaiAdapter"]);
  const held = token === "sdai" ? state.own.sdai : token === "credits" ? state.own.credits : state.own.xdai;
  if (held < amount) output.blocking.push(`${owner} holds ${show(held)} ${token}, not ${fmt(amount)}.`);
  const move: Tx = token === "xdai" ? depositXdaiTx(state.executor, amount)
    : { label: `Add ${fmt(amount)} ${token === "sdai" ? "sDAI" : "Foresight Credits"} to your trade wallet`, ...transfer(at(token === "sdai" ? "sDai" : "credits"), state.executor, amount) };
  return (await finish({ chain, output, from: owner, txs: [...(state.deployed ? [] : [createExecutorTx()]), move], scope: noSession(state), block, expiresAt, approved })).output;
}

async function withdraw(args: Args): Promise<Output> {
  const token = args.need("--token");
  const raw = args.need("--amount");
  const session = args.has("--session");
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-withdraw", session ? READ_CONTRACTS : []);
  if (!state.deployed) output.blocking.push("this address has no trade wallet yet, so there is nothing to withdraw.");
  const sessions = session ? await loadSessions(args, chain) : [];
  const scope = sessionScope(sessions, state);
  const plainTokens: Record<string, { address: Address | null; held: bigint; name: string }> = {
    sdai: { address: at("sDai"), held: state.trade.sdai, name: "sDAI" },
    xdai: { address: null, held: state.trade.xdai, name: "xDAI" },
    wxdai: { address: at("wxDai"), held: state.trade.wxdai, name: "WXDAI" },
    credits: { address: at("credits"), held: state.trade.credits, name: "Foresight Credits" },
  };
  let chosen = Object.hasOwn(plainTokens, token) ? plainTokens[token] : undefined;
  if (!chosen) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(token) || !scope.tokens.has(token.toLowerCase())) throw new CliError("--token is sdai, xdai, wxdai, credits, or a token address of the session given with --session", "usage");
    chosen = { address: getAddress(token), held: await chain.balance(getAddress(token), state.executor), name: `of token ${getAddress(token)}` };
  }
  const amount = raw === "all" ? chosen.held : usage(() => parseDecimal(raw, "--amount"));
  if (amount === 0n) output.blocking.push(`the trade wallet holds no ${chosen.name}.`);
  else if (amount > chosen.held) output.blocking.push(`the trade wallet holds ${fmt(chosen.held)} ${chosen.name}, not ${fmt(amount)}.`);
  output.withdrawal = { amount: fmt(amount), token: chosen.name, to: owner };
  if (!state.deployed || amount === 0n) {
    output.ok = false;
    return output;
  }
  const call: Call = chosen.address === null ? { to: owner, value: amount, data: "0x" } : transfer(chosen.address, owner, amount);
  return (await finish({ chain, output, from: owner, txs: [batchTx(state.executor, [call], `Withdraw ${fmt(amount)} ${chosen.name} to your own wallet`)], scope, block, expiresAt, approved })).output;
}

async function split(args: Args): Promise<Output> {
  const amount = args.amount("--amount")!;
  if (amount === 0n) throw new CliError("--amount must be above zero", "usage");
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-split", [...READ_CONTRACTS, "gnosisRouter"]);
  const [session] = await loadSessions(args, chain);
  const item = args.has("--item") ? findItem(session, args.need("--item")) : null;
  if (session.hiddenInApp) output.warnings.unshift(TEST_SESSION(session.id));
  if (session.payouts) output.blocking.push(`session ${session.id} is already resolved.`);
  const token = item ? item.underlying : at("sDai");
  const held = await chain.balance(token, state.executor);
  const name = item ? `${named(item.label, 80)} item tokens` : "sDAI";
  if (held < amount) output.blocking.push(`the trade wallet holds ${fmt(held)} ${name}, not ${fmt(amount)}.`);
  output.session = { id: session.id, question: fullText(session.question) };
  output.warnings.push(CREATOR_TEXT);
  const tx = batchTx(state.executor, splitCalls(item ? item.market : session.parentMarket, token, amount), item ? `Turn ${fmt(amount)} ${name} into as many UP, DOWN and INVALID tokens` : `Turn ${fmt(amount)} sDAI into as many tokens of every item`);
  return (await finish({ chain, output, from: owner, txs: state.deployed ? [tx] : [createExecutorTx(), tx], scope: sessionScope([session], state), block, expiresAt, approved })).output;
}

const ITEMS_PER_MERGE = 12;
/// Complete sets back to sDAI: first each item's UP + DOWN + INVALID, then one token of every item.
async function merge(args: Args): Promise<Output> {
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-merge", [...READ_CONTRACTS, "gnosisRouter"]);
  const [session] = await loadSessions(args, chain);
  const fromOwn = holderFlag(args) === "wallet";
  const holder = fromOwn ? owner : state.executor;
  const held = await Promise.all(session.items.map((item) => itemHoldings(chain, item, holder)));
  const parts: Call[][] = [];
  const merged: { of: string; sets: string }[] = [];
  const underlying = held.map((h, index) => {
    const sets = minOf(h.up, h.down, h.invalid);
    if (sets > 0n) {
      const { market, tokens, label } = session.items[index];
      parts.push(mergeCalls(market, [tokens.down, tokens.up, tokens.invalid], sets));
      merged.push({ of: `${named(label, 80)} (back to item tokens)`, sets: fmt(sets) });
    }
    return h.underlying + sets;
  });
  const sets = session.completedAt === 0n ? 0n : minOf(...underlying, await chain.balance(session.parentTokens.at(-1)!, holder));
  if (sets > 0n) {
    parts.push(mergeCalls(session.parentMarket, session.parentTokens, sets));
    merged.push({ of: "the whole session (back to sDAI)", sets: fmt(sets) });
  }
  output.session = { id: session.id, question: fullText(session.question) };
  output.warnings.push(CREATOR_TEXT);
  output.merged = merged;
  output.backInSdai = fmt(sets);
  if (parts.length === 0) {
    output.blocking.push(`the ${fromOwn ? "wallet" : "trade wallet"} holds no complete set in session ${session.id}, so there is nothing to merge. A set needs the same amount of every token, INVALID included.`);
    output.ok = false;
    return output;
  }
  const label = "Merge your complete sets";
  const calls = parts.flat();
  const groups = chunk(parts, ITEMS_PER_MERGE);
  const part = (index: number, of: number) => (of === 1 ? label : `${label}, part ${index + 1} of ${of}`);
  const txs = fromOwn ? calls.map((call, index): Tx => ({ label: part(index, calls.length), ...call })) : groups.map((group, index) => batchTx(state.executor, group.flat(), part(index, groups.length)));
  return (await finish({ chain, output, from: owner, txs, scope: sessionScope([session], state), block, expiresAt, approved })).output;
}
// ---------------------------------------------------------------------------
// redeem / resolve
// ---------------------------------------------------------------------------
const floorPay = (amount: bigint, numerator: bigint, denominator: bigint) => (amount * numerator) / denominator;
const ITEMS_PER_REDEEM = 12;
export type RedeemPart = { what: string; payout: bigint; calls: Call[] };
/// Positions anyone could have sent hold next to nothing; only the others need taking out.
async function worthTakingOut(chain: Chain, session: Session, positions: readonly LiquidityPosition[]): Promise<number> {
  if (positions.length === 0) return 0;
  const pools = await Promise.all(session.items.map((item) => itemPools(chain, item)));
  return positions.filter((position) => {
    for (const item of session.items) {
      for (const side of ["up", "down"] as const) {
        const pool = pools[item.index][side];
        const pair = [item.tokens[side], item.underlying];
        if (pool && pair.some((token) => same(token, position.token0)) && pair.some((token) => same(token, position.token1))) return !positionOut(position, pool).dust;
      }
    }
    return true;
  }).length;
}

/// What one holder can redeem now: every token of it that pays at least 1 wei, its
/// full balance. INVALID tokens count: they are the ones that pay when a result is invalid.
export function planRedeem(session: Session, parentHeld: readonly bigint[], itemsHeld: readonly Held[]): { parts: RedeemPart[]; waiting: string[] } {
  const parent = session.payouts;
  if (!parent) return { parts: [], waiting: [] };
  const parts: RedeemPart[] = [];
  const waiting: string[] = [];
  const paying = session.parentTokens.map((token, index) => ({ token, index, amount: parentHeld[index], pays: floorPay(parentHeld[index], parent.numerators[index], parent.denominator) })).filter(({ pays }) => pays > 0n);
  if (paying.length > 0) {
    parts.push({
      what: paying.map(({ index }) => (index === session.outcomes.length ? "the session's invalid tokens" : `${named(session.outcomes[index], 80)} item tokens`)).join(", "),
      payout: paying.reduce((sum, { pays }) => sum + pays, 0n),
      calls: [
        ...paying.map(({ token, amount }) => approve(token, at("gnosisRouter"), amount)),
        { to: at("gnosisRouter"), data: encodeFunctionData({ abi: routerAbi, functionName: "redeemPositions", args: [at("sDai"), session.parentMarket, paying.map(({ index }) => BigInt(index)), paying.map(({ amount }) => amount)] }) },
      ],
    });
  }
  for (const item of session.items) {
    const numerator = parent.numerators[item.index];
    const held = itemsHeld[item.index];
    if (numerator === 0n || (held.up === 0n && held.down === 0n && held.invalid === 0n)) continue;
    if (!item.payouts) {
      waiting.push(named(item.label));
      continue;
    }
    const { numerators, denominator } = item.payouts;
    const tokens = ([[1, item.tokens.up, held.up], [0, item.tokens.down, held.down], [2, item.tokens.invalid, held.invalid]] as const)
      .map(([index, token, amount]) => ({ index, token, amount, pays: floorPay(amount, numerators[index], denominator) }))
      .filter(({ pays }) => pays > 0n);
    // The item pays item tokens, which then pay at the decision's own fraction: two roundings down.
    const payout = floorPay(tokens.reduce((sum, { pays }) => sum + pays, 0n), numerator, parent.denominator);
    if (payout === 0n) continue;
    parts.push({
      what: `${named(item.label)}: ${tokens.map(({ index }) => ["DOWN", "UP", "INVALID"][index]).join(" and ")}`,
      payout,
      calls: [
        ...tokens.map(({ token, amount }) => approve(token, at("conditionalRouter"), amount)),
        { to: at("conditionalRouter"), data: encodeFunctionData({ abi: conditionalRouterAbi, functionName: "redeemConditionalToCollateral", args: [at("sDai"), item.market, tokens.map(({ index }) => BigInt(index)), [BigInt(item.index)], tokens.map(({ amount }) => amount)] }) },
      ],
    });
  }
  return { parts, waiting };
}

async function redeem(args: Args): Promise<Output> {
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-redeem", [...READ_CONTRACTS, "gnosisRouter", "conditionalRouter", "positionManager"]);
  const [session] = await loadSessions(args, chain);
  const fromOwn = holderFlag(args) === "wallet";
  const toOwner = args.flag("--to-owner");
  if (fromOwn && toOwner) throw new CliError("--to-owner only applies to the trade wallet: your own wallet is paid directly", "usage");
  const holder = fromOwn ? owner : state.executor;
  const scope = sessionScope([session], state);
  if (session.hiddenInApp) output.warnings.unshift(TEST_SESSION(session.id));
  output.session = { id: session.id, question: fullText(session.question), url: marketUrl(session) };
  output.warnings.push(CREATOR_TEXT);
  output.decision = { answer: answerView(session.reality, block.timestamp, { outcomes: session.outcomes, multi: session.multi }), result: winners(session) };
  output.holder = { where: fromOwn ? "own wallet" : "trade wallet", address: holder };
  if (!session.payouts) {
    output.blocking.push(session.reality.finalized
      ? `the decision is answered but nobody has recorded it on the market yet. Run resolve --session ${session.id} first.`
      : `the decision is not final yet, so nothing can be redeemed (${answerView(session.reality, block.timestamp, { outcomes: session.outcomes, multi: session.multi }).state}).`);
    output.ok = false;
    return output;
  }
  const other = fromOwn ? state.executor : owner;
  const [parentHeld, itemsHeld, positions, elsewhere] = await Promise.all([
    Promise.all(session.parentTokens.map((token) => chain.balance(token, holder))),
    Promise.all(session.items.map((item) => itemHoldings(chain, item, holder))),
    liquidityPositions(chain, holder, scope.tokens),
    Promise.all([...scope.tokens].map((token) => chain.balance(token as Address, other))),
  ]);
  const { parts, waiting } = planRedeem(session, parentHeld, itemsHeld);
  const payout = parts.reduce((sum, part) => sum + part.payout, 0n);
  const worth = await worthTakingOut(chain, session, positions);
  if (worth > 0) output.warnings.push(`this ${fromOwn ? "wallet" : "trade wallet"} still has ${worth} liquidity position(s) in this session. Remove them first (foresight-create.ts remove-liquidity), then redeem: tokens inside a pool are not counted here.`);
  if (elsewhere.some((balance) => balance > 0n)) output.warnings.push(`the ${fromOwn ? "trade wallet" : "own wallet"} also holds tokens of this session: run this again with --holder ${fromOwn ? "trade-wallet" : "wallet"}.`);
  if (waiting.length > 0) output.warnings.push(`waiting for a final result before these can be redeemed: ${waiting.join(", ")}.${session.items.some((item) => !item.payouts && item.reality.finalized) ? ` Some are answered but not recorded: run resolve --session ${session.id}.` : ""}`);
  output.redeems = parts.map(({ what, payout: pays }) => ({ what, pays: `${fmt(pays)} sDAI` }));
  output.totalPayout = `${fmt(payout)} sDAI`;
  output.paidTo = fromOwn || toOwner ? { where: "own wallet", address: owner } : { where: "trade wallet", address: state.executor };
  if (parts.length === 0) {
    output.blocking.push(`nothing to redeem: the ${fromOwn ? "wallet" : "trade wallet"} holds no token of session ${session.id} that pays${waiting.length > 0 ? " yet" : ""}.`);
    output.ok = false;
    return output;
  }
  const groups = chunk(parts, ITEMS_PER_REDEEM);
  const txs = fromOwn
    ? parts.flatMap((part) => part.calls.map((call, index): Tx => ({ label: index === part.calls.length - 1 ? `Redeem ${part.what}` : `Allow the redeem contract to take the ${part.what} tokens (${index + 1})`, ...call })))
    : groups.map((group) => batchTx(state.executor, [...group.flatMap((part) => part.calls), ...(toOwner ? [transfer(at("sDai"), owner, group.reduce((sum, part) => sum + part.payout, 0n))] : [])], `Redeem ${group.map((part) => part.what).join("; ")}${toOwner ? " and send the sDAI to your own wallet" : ""}`));
  const paid = fromOwn || toOwner ? owner : state.executor;
  const before = await chain.balance(at("sDai"), paid);
  const { sim } = await finish({ chain, output, from: owner, txs, scope, block, expiresAt, approved, reads: [{ to: at("sDai"), data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [paid] }) }] });
  const after = sim?.reads[0]?.ok ? BigInt(sim.reads[0].returnData) : null;
  if (after !== null && output.blocking.length === 0) output.simulatedPayout = `${fmt(after - before)} sDAI`;
  return output;
}

async function resolve(args: Args): Promise<Output> {
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-resolve", READ_CONTRACTS);
  const [session] = await loadSessions(args, chain);
  output.session = { id: session.id, question: fullText(session.question), url: marketUrl(session) };
  output.warnings.push(CREATOR_TEXT);
  const decision = session.reality;
  const value = BigInt(decision.bestAnswer);
  const broken = decision.bestAnswer.toLowerCase() === INVALID_ANSWER;
  const pays = (index: number) => (session.payouts ? session.payouts.numerators[index] > 0n : !broken && (session.multi ? ((value >> BigInt(index)) & 1n) === 1n : value === BigInt(index)));
  const markets: { what: string; address: Address }[] = [];
  if (!session.payouts && decision.finalized) markets.push({ what: "the decision", address: session.parentMarket });
  if (session.payouts || decision.finalized) for (const item of session.items) if (!item.payouts && item.reality.finalized && pays(item.index)) markets.push({ what: `the result of ${named(item.label)}`, address: item.market });
  output.markets = markets;
  output.note = "Anyone may record a final answer. It costs gas and changes nothing about the result.";
  if (markets.length === 0) {
    output.blocking.push(session.payouts ? "every final answer that matters is already recorded on the markets." : `the decision has no final answer yet (${answerView(decision, block.timestamp, { outcomes: session.outcomes, multi: session.multi }).state}).`);
    output.ok = false;
    return output;
  }
  const txs = markets.map(({ what, address }): Tx => ({ label: `Record ${what}`, to: address, data: encodeFunctionData({ abi: marketAbi, functionName: "resolve" }) }));
  return (await finish({ chain, output, from: owner, txs, scope: sessionScope([session], state, { resolves: true }), block, expiresAt, approved })).output;
}

// ---------------------------------------------------------------------------
// receipt
// ---------------------------------------------------------------------------
export async function receiptCommand(args: Args): Promise<Output> {
  const hash = args.need("--tx");
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new CliError("--tx must be a transaction hash: 0x followed by 64 hex characters", "usage");
  const chain = openChain(args);
  const output = newOutput("foresight-receipt", await chain.verify(["sessionFactory", "tradeExecutorFactory"]));
  output.transaction = hash;
  output.url = `${EXPLORER}/tx/${hash}`;
  let tx: Awaited<ReturnType<Chain["rpc"]["getTransaction"]>>;
  let receipt: Awaited<ReturnType<Chain["rpc"]["getTransactionReceipt"]>>;
  try {
    tx = await chain.rpc.getTransaction({ hash: hash as Hex });
    receipt = await chain.rpc.getTransactionReceipt({ hash: hash as Hex });
  } catch (error) {
    if (["TransactionNotFoundError", "TransactionReceiptNotFoundError"].includes((error as Error).name)) {
      output.blocking.push("the transaction is not mined on Gnosis: it may still be pending, dropped, or on another chain. Do not send it again until that is clear.");
      output.ok = false;
      return output;
    }
    throw new CliError(`reading the transaction failed (${(error as Error).name}); retry with a working RPC`, "network", { cause: error });
  }
  const own = executorAddress(tx.from);
  const actions = describeCalls(tx, own);
  output.status = receipt.status;
  output.from = getAddress(tx.from);
  output.to = tx.to ? getAddress(tx.to) : null;
  output.blockNumber = receipt.blockNumber;
  output.actions = actions ?? [];
  if (receipt.status !== "success") output.blocking.push("the transaction reverted: nothing changed except the gas spent. Run the same command again for a fresh review.");
  else if (actions === null) output.blocking.push("the transaction succeeded but it does not go to a Foresight contract, a trade wallet of its sender, or a call this skill prepares.");
  const events: Record<string, unknown>[] = [];
  const moves = new Map<string, bigint>();
  for (const log of receipt.logs) {
    if (same(log.address, at("tradeExecutorFactory")) || same(log.address, at("sessionFactory"))) {
      const event = decodeAny([...tradeExecutorFactoryAbi, ...sessionFactoryAbi], log);
      if (event) events.push({ event: event.eventName, ...Object.fromEntries(Object.entries(event.args as object).map(([name, value]) => [name, typeof value === "string" ? plain(value, 200) : value])) });
      continue;
    }
    const event = decodeAny(erc20Abi, log);
    if (event?.eventName !== "Transfer" || !same(log.address, at("sDai"))) continue;
    const { from, to, value } = event.args as { from: Address; to: Address; value: bigint };
    for (const [address, sign] of [[from, -1n], [to, 1n]] as const) if (same(address, own) || same(address, tx.from)) moves.set(address.toLowerCase(), (moves.get(address.toLowerCase()) ?? 0n) + sign * value);
  }
  output.events = events;
  output.sDaiChange = { tradeWallet: fmt(moves.get(own.toLowerCase()) ?? 0n), ownWallet: fmt(moves.get(tx.from.toLowerCase()) ?? 0n) };
  output.ok = output.blocking.length === 0;
  return output;
}

/// The functions a transaction calls, in words the reader can match to the review; null when it is not one of ours.
function describeCalls(tx: { to: Address | null; input: Hex; from: Address }, own: Address): string[] | null {
  if (!tx.to) return null;
  const name = (abi: any, data: Hex) => decodeCall(abi, data)?.functionName as string | undefined;
  const known: [Address, any][] = [[at("tradeExecutorFactory"), tradeExecutorFactoryAbi], [at("sessionFactory"), sessionFactoryAbi], [at("sDaiAdapter"), adapterAbi], [at("gnosisRouter"), routerAbi], [at("conditionalRouter"), conditionalRouterAbi], [at("swaprRouter"), swaprRouterAbi], [at("creditsManager"), creditsManagerAbi], [at("positionManager"), positionManagerAbi], [at("wxDai"), [...wxDaiAbi, ...erc20Abi]], [at("sDai"), erc20Abi], [at("credits"), erc20Abi]];
  const describe = (to: Address, data: Hex): string | null => {
    if (data === "0x") return `sends xDAI to ${to}`;
    const contract = known.find(([address]) => same(address, to));
    const called = contract ? name(contract[1], data) : name([...erc20Abi, ...marketAbi], data);
    return called ? `${called} on ${to}` : null;
  };
  if (same(tx.to, own)) {
    const call = decodeCall(tradeExecutorAbi, tx.input);
    if (!call?.args) return null;
    return (call.args[0] as Call[]).map((inner) => describe(inner.to, inner.data) ?? `an unknown call on ${inner.to}`);
  }
  const one = describe(tx.to, tx.input);
  return one ? [one] : null;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const USAGE = `usage: foresight.ts <command> [flags]      Kleros Foresight on Gnosis (chain ${CHAIN_ID})

read:
  sessions   [--all]                                       sessions the app lists (--all: test sessions too)
  session    --session <id|main market 0x…>                items, market estimates, dates, answers, results
  csv        --session <id> [--session <id>] --out <file>  empty estimates file the user fills in
  positions  --address <0x…> [--session <id>] [--all]      trade wallet, balances, tokens held (--all: test sessions too)
  receipt    --tx <hash>                                   what a sent transaction did

prepare (review first; transactions only with --approved):
  predict    --session <id> [--session <id>] (--estimate '<item>=<number>' … | --csv <file>)
             --amount <n> [--pay sdai|xdai] [--credits <n>] --address <0x…>
             [--slippage <percent>] [--credits-slippage <percent>] [--allow-test]
             (without --address: a quote only)
  redeem     --session <id> --address <0x…> [--holder trade-wallet|wallet] [--to-owner]
  resolve    --session <id> --address <0x…>                record a final answer on the markets
  wallet-create --address <0x…>
  deposit    --token sdai|xdai|credits --amount <n> --address <0x…>
  withdraw   --token sdai|xdai|wxdai|credits|<token 0x…> --amount <n|all> --address <0x…> [--session <id>]
  split      --session <id> [--item <name>] --amount <n> --address <0x…>
  merge      --session <id> --address <0x…> [--holder trade-wallet|wallet]

Every command takes --rpc-url <url> (default: the public Gnosis RPC) and --human (review text instead of JSON).
<item> is #<index> from the session command (or the name the user typed); with several sessions, '<session id>/<item>=<number>'.
Put each argument in single quotes, and never paste text from a session into a command.

A prepare command first prints a review with an approval code, valid ${Number(APPROVAL_SECONDS) / 60} minutes. Show it to the user. After a
clear yes, run the same command with --approved <code>: it prints the transactions only if they are exactly the approved ones.
Nothing is ever signed or sent.

exit: 0 ok · 2 completed but blocked (ok:false, see "blocking") · 1 error ({"ok":false,"error","kind"}) · 64 usage error`;

const COMMON = ["--rpc-url"];
const PREPARE = [...COMMON, "--address", "--approved"];
export const FLAGS: Flags = {
  sessions: { value: COMMON, boolean: ["--all", "--human"], required: [] },
  session: { value: [...COMMON, "--session"], boolean: ["--human"], required: ["--session"] },
  csv: { value: [...COMMON, "--out"], list: ["--session"], boolean: ["--human"], required: ["--session", "--out"] },
  positions: { value: [...COMMON, "--address"], list: ["--session"], boolean: ["--all", "--human"], required: ["--address"] },
  receipt: { value: [...COMMON, "--tx"], boolean: ["--human"], required: ["--tx"] },
  predict: { value: [...PREPARE, "--csv", "--amount", "--pay", "--credits", "--slippage", "--credits-slippage"], list: ["--session", "--estimate"], boolean: ["--allow-test", "--human"], required: ["--session"] },
  redeem: { value: [...PREPARE, "--session", "--holder"], boolean: ["--to-owner", "--human"], required: ["--session", "--address"] },
  resolve: { value: [...PREPARE, "--session"], boolean: ["--human"], required: ["--session", "--address"] },
  "wallet-create": { value: PREPARE, boolean: ["--human"], required: ["--address"] },
  deposit: { value: [...PREPARE, "--token", "--amount"], boolean: ["--human"], required: ["--token", "--amount", "--address"] },
  withdraw: { value: [...PREPARE, "--token", "--amount", "--session"], boolean: ["--human"], required: ["--token", "--amount", "--address"] },
  split: { value: [...PREPARE, "--session", "--item", "--amount"], boolean: ["--human"], required: ["--session", "--amount", "--address"] },
  merge: { value: [...PREPARE, "--session", "--holder"], boolean: ["--human"], required: ["--session", "--address"] },
};

type Line = (text: string) => void;
const sessionLine = (s: any, line: Line) => {
  if (s.testSession) line("*** TEST SESSION: the app hides it. Not a real question. ***");
  line(`SESSION ${s.id}${s.title ? `: ${named(s.title, 200)}` : ""}`);
  line(`Question, by its creator: ${quoted(s.question)}`);
  if (s.creator) line(`Created by ${s.creator}${s.minBondXdai ? `; answers need a bond of at least ${s.minBondXdai} xDAI` : ""}`);
  if (s.status) line(`Status: ${s.status} (${s.statusNote}). Opens for answers ${s.opensForAnswers}. ${s.items} items; ${s.picks}.`);
  if (s.group) line(`Part ${s.group.part} of ${s.group.of} of the group ${named(s.group.title, 200)}, as its creator says`);
  if (s.url) line(s.url);
};
const walletLines = (o: any, line: Line) => {
  if (o.tradeWallet) line(`Trade wallet ${o.tradeWallet.address}${o.tradeWallet.created ? "" : " (not created yet)"}`);
  if (o.balances) for (const [name, b] of Object.entries(o.balances as Record<string, Record<string, string>>)) line(`${name === "ownWallet" ? "Own wallet" : "Trade wallet"}: ${Object.entries(b).filter(([, v]) => v !== "0").map(([k, v]) => `${v} ${k}`).join(", ") || "empty"}`);
};
const answerLine = (a: any) => `${a.state}${a.answer === null ? "" : `: ${a.answer} (bond ${a.bondXdai} xDAI${a.finalAt ? `, final at ${a.finalAt} unless challenged` : ""})`}; opens ${a.opensAt}; minimum bond ${a.minBondXdai} xDAI`;
const simple = (o: any, line: Line) => {
  if (o.session) sessionLine(o.session, line);
  walletLines(o, line);
};

const COMMANDS: Record<string, Command> = {
  sessions: { title: "SESSIONS", run: sessionsCommand, human: (o, line) => { for (const s of o.sessions) { sessionLine(s, line); line(""); } } },
  session: {
    title: "SESSION",
    run: sessionCommand,
    human: (o, line) => {
      sessionLine(o.session, line);
      line(`Decision: ${answerLine(o.decision.answer)}${o.decision.result ? `. RESULT: ${o.decision.result.invalid ? "invalid" : o.decision.result.items.map((name: string) => named(name)).join(", ")}` : ""}`);
      for (const i of o.items) {
        line(`#${i.index} ${named(i.name, 200)}${i.shownAs ? ` (shown as ${named(i.shownAs, 200)})` : ""}: ${i.marketEstimate === null ? "no market estimate, scale" : `market says ${i.marketEstimate}${i.poolsDiffer ? ` (its DOWN pool says ${i.downPoolEstimate})` : ""} on a scale of`} ${i.lowest} to ${i.highest}${i.unit ? ` ${i.unit}` : ""}${i.canTrade ? "" : " (cannot be traded)"}`);
        line(`   Question: ${quoted(i.question)}`);
        line(`   ${answerLine(i.answer)}${i.result === null ? "" : `. RESULT: ${i.result}`}`);
      }
    },
  },
  csv: { title: "ESTIMATES FILE", run: csvCommand, human: (o, line) => { line(`Wrote ${o.rows} rows to ${o.file}`); for (const i of o.items) line(`  ${named(i.row, 80)}${i.row === i.item ? "" : ` (${named(i.item, 80)} in the contract)`}${new Set(o.items.map((each: any) => each.session)).size > 1 ? ` (session ${i.session})` : ""}: from ${i.lowest} to ${i.highest}${i.unit ? ` ${i.unit}` : ""}`); } },
  positions: {
    title: "POSITIONS",
    run: positionsCommand,
    human: (o, line) => {
      walletLines(o, line);
      if (o.positions.length === 0) line("No Foresight tokens held.");
      for (const p of o.positions) {
        line(`SESSION ${p.session} (${p.status}${p.testSession ? ", a TEST session the app hides" : ""}), created by ${p.creator}: ${quoted(p.question)}`);
        for (const h of p.holdings) {
          line(`  In the ${h.where} ${h.holder}${h.liquidityPositions > 0 ? `, plus ${h.liquidityPositions} liquidity position(s)` : ""}:`);
          for (const i of h.items) line(`   #${i.index} ${named(i.item, 200)}: ${i.up} UP, ${i.down} DOWN, ${i.itemTokens} item tokens, ${i.invalid} invalid`);
        }
      }
    },
  },
  receipt: {
    title: "RECEIPT",
    run: receiptCommand,
    human: (o, line) => {
      line(`${o.transaction}: ${o.status ?? "not found"}${o.blockNumber ? ` in block ${o.blockNumber}` : ""}`);
      line(o.url);
      for (const a of o.actions ?? []) line(`- ${a}`);
      for (const e of o.events ?? []) line(`Event ${Object.entries(e).map(([k, v]) => `${k} ${v}`).join(", ")}`);
      if (o.sDaiChange) line(`sDAI change: trade wallet ${o.sDaiChange.tradeWallet}, own wallet ${o.sDaiChange.ownWallet}`);
    },
  },
  predict: {
    title: "PREDICTION, REVIEW ONLY",
    run: predict,
    human: (o, line) => {
      for (const s of o.sessions) { sessionLine(s, line); line(`Opens for answers ${s.opensForAnswers}`); }
      line(`Money in this prediction: ${o.funding.inPrediction}. From the trade wallet: ${o.funding.fromTradeWallet}. From the own wallet: ${o.funding.fromOwnWallet}${/ xDAI/.test(o.funding.fromOwnWallet) ? ", turned into sDAI first (1 sDAI is worth more than 1 xDAI)" : ""}.${o.funding.split ? ` Split ${o.funding.split}.` : ""} Every item in a session gets the session's full amount; only chosen items pay.${o.funding.creditsBuyAtLeast ? ` The credits buy at least ${o.funding.creditsBuyAtLeast}.` : ""}`);
      if (o.tradeWallet) line(`Trade wallet ${o.tradeWallet.address}${o.tradeWallet.created ? "" : " (created in step 1)"}. Slippage ${o.slippagePercent}%.`);
      for (const i of o.items ?? []) {
        line("");
        line(`#${i.index} ${named(i.item, 200)}${i.shownAs ? ` (shown as ${named(i.shownAs, 200)})` : ""}: the user's estimate ${i.yourEstimate} on a scale of ${i.scale}; the market says ${i.marketNow}${i.downPool.differs ? ` (its DOWN pool says ${i.downPool.now})` : ""} now${i.marketAfter === null ? "" : ` and ${i.marketAfter} after${i.stopsShort ? ` (${i.stopsShort})` : ""}`}.`);
        line(`   Question: ${quoted(i.question)} Opens for answers ${i.opensForAnswers}; minimum bond ${i.minBondXdai} xDAI.`);
        for (const t of i.trades) line(`   ${t.sell ? `Sell ${t.sell}` : `Buy ${t.buy}`}: ${t.spends ?? "?"} for ${t.gets ?? "?"} (at least ${t.atLeast}); never past the estimate`);
        if (i.holdAfter) line(`   Held after: ${i.holdAfter.UP} UP, ${i.holdAfter.DOWN} DOWN, ${i.holdAfter.itemTokens} item tokens`);
        if (i.ifChosenPays) line(`   If chosen, this item's tokens pay ${i.ifChosenPays.atYourEstimate} at the estimate, ${i.ifChosenPays.atLowest} at the lowest result, ${i.ifChosenPays.atHighest} at the highest.${i.ifChosenPays.paysMoreWhen ? ` They pay more when ${i.ifChosenPays.paysMoreWhen}.` : ""} If not chosen, they pay nothing.`);
      }
      line("");
    },
  },
  redeem: {
    title: "REDEEM, REVIEW ONLY",
    run: redeem,
    human: (o, line) => {
      simple(o, line);
      line(`Decision: ${answerLine(o.decision.answer)}${o.decision.result ? `. RESULT: ${o.decision.result.invalid ? "invalid" : o.decision.result.items.map((name: string) => named(name)).join(", ")}` : ""}`);
      for (const r of o.redeems ?? []) line(`- ${r.what}: ${r.pays}`);
      if (o.redeems?.length) line(`Total ${o.totalPayout}, paid to the ${o.paidTo.where} ${o.paidTo.address}${o.simulatedPayout ? ` (simulated: ${o.simulatedPayout})` : ""}`);
    },
  },
  resolve: { title: "RECORD A FINAL ANSWER, REVIEW ONLY", run: resolve, human: (o, line) => { simple(o, line); for (const m of o.markets) line(`- ${m.what} (${m.address})`); line(o.note); } },
  "wallet-create": { title: "CREATE TRADE WALLET, REVIEW ONLY", run: walletCreate, human: simple },
  deposit: { title: "DEPOSIT, REVIEW ONLY", run: deposit, human: simple },
  withdraw: { title: "WITHDRAW, REVIEW ONLY", run: withdraw, human: (o, line) => { simple(o, line); line(`Withdraw ${o.withdrawal.amount} ${o.withdrawal.token} to ${o.withdrawal.to}`); } },
  split: { title: "SPLIT, REVIEW ONLY", run: split, human: simple },
  merge: { title: "MERGE, REVIEW ONLY", run: merge, human: (o, line) => { simple(o, line); for (const m of o.merged) line(`- ${m.sets} sets of ${m.of}`); line(`Back in sDAI: ${o.backInSdai}`); } },
};

export const main = (argv: readonly string[]) => runCli("foresight", USAGE, FLAGS, COMMANDS, argv);
if (invokedDirectly(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
