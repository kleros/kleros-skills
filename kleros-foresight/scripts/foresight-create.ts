// Kleros Foresight for people who set up sessions: check a draft, write its
// display document, prepare the session's creation, add and remove liquidity.
// Prepare-only: never signs, sends, uploads or reads a key.
import { randomBytes } from "node:crypto";
import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import {
  CREATOR_TEXT,
  APPROVAL_SECONDS, CHAIN_ID, CliError, EXPLORER, IPFS_GATEWAY, MAX_QUESTION_CHARS, READ_CONTRACTS, STATUS_NOTES, TEST_SESSION, WAD,
  LIQUIDITY_SLIPPAGE_BPS, allSessions, amount0Delta, amount1Delta, approve, at, batchTx, breaksOracle, positionOut, itemRef, quoted, traps, estimateForPrice, fetchJson, findItem, finish, fmt, fullText, fundTradeWallet, holderFlag, invokedDirectly, ipfsPath, isLive, itemPools, less, liquidityPositions, loadSession, loadSessions, maxOf, minOf, named, near, newOutput, parseDecimal, plain, positionManagerAbi, priceFromSqrt, rawSession, readText, runCli, same, sessionFactoryAbi, sessionScope, shortError, show, splitCalls, sqrtFromPrice, sqrtPriceAtTick, usage, walletCommand, writeNew,
  type Args, type Call, type Command, type Flags, type Item, type Output, type Pool, type Session, type Side, type Tx,
} from "./lib.ts";

// ---------------------------------------------------------------------------
// The draft: what the creator decides, in their own terms
// ---------------------------------------------------------------------------
export type DraftItem = { name: string; shownAs?: string; token?: string; color?: string; details?: string; images?: { title: string; url: string }[]; question?: string; lowest?: string; highest?: string; opensForAnswers?: string };
export type Draft = {
  question: string;
  pick: "one" | "several";
  items: DraftItem[];
  itemQuestion: string;
  unit: string;
  lowest: string;
  highest: string;
  opensForAnswers: string;
  minBond?: string;
  category?: string;
  language?: string;
  title: string;
  description: string;
  itemName: string;
  itemNamePlural: string;
  heroImage: string;
  icon: string;
  details?: string[];
  group?: { key: string; title: string; index: number; count: number };
};
type Shape = Record<string, "text" | "texts" | "items" | "images" | "group">;
const ITEM_SHAPE: Shape = { name: "text", shownAs: "text", token: "text", color: "text", details: "text", images: "images", question: "text", lowest: "text", highest: "text", opensForAnswers: "text" };
const DRAFT_SHAPE: Shape = { question: "text", pick: "text", items: "items", itemQuestion: "text", unit: "text", lowest: "text", highest: "text", opensForAnswers: "text", minBond: "text", category: "text", language: "text", title: "text", description: "text", itemName: "text", itemNamePlural: "text", heroImage: "text", icon: "text", details: "texts", group: "group" };

/// Amounts are quoted text: a JSON number loses digits before this file ever sees it.
function checkShape(value: unknown, shape: Shape, where: string) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${where} must be a JSON object`);
  for (const [name, each] of Object.entries(value)) {
    const kind = Object.hasOwn(shape, name) ? shape[name] : undefined;
    const field = `${where}.${plain(name, 40)}`;
    const list = () => { if (!Array.isArray(each)) throw new Error(`${field} must be a list`); return each as unknown[]; };
    if (!kind) throw new Error(`${field} is not a field of a draft; allowed here: ${Object.keys(shape).join(", ")}`);
    if (kind === "text" && typeof each !== "string") throw new Error(`${field} must be text in quotes`);
    if (kind === "texts" && !list().every((one) => typeof one === "string")) throw new Error(`${field} must be a list of texts`);
    if (kind === "items") list().forEach((one, index) => checkShape(one, ITEM_SHAPE, `item ${index + 1}`));
    if (kind === "images") list().forEach((one, index) => checkShape(one, { title: "text", url: "text" }, `${field} ${index + 1}`));
    if (kind === "group") {
      const g = each as Draft["group"];
      if (typeof g !== "object" || g === null || typeof g.key !== "string" || typeof g.title !== "string" || !Number.isInteger(g.index) || !Number.isInteger(g.count) || Object.keys(g).length !== 4) throw new Error(`${field} must be {"key": text, "title": text, "index": number from 0, "count": number}`);
    }
  }
}
export function parseDraft(text: string): Draft {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`the draft is not valid JSON: ${(error as Error).message}`);
  }
  checkShape(value, DRAFT_SHAPE, "draft");
  const draft = value as Partial<Draft>;
  return { ...draft, question: draft.question ?? "", pick: (draft.pick ?? "") as Draft["pick"], items: (draft.items ?? []).map((item) => ({ ...item, name: item.name ?? "" })), itemQuestion: draft.itemQuestion ?? "", unit: draft.unit ?? "", lowest: draft.lowest ?? "", highest: draft.highest ?? "", opensForAnswers: draft.opensForAnswers ?? "", title: draft.title ?? "", description: draft.description ?? "", itemName: draft.itemName ?? "", itemNamePlural: draft.itemNamePlural ?? "", heroImage: draft.heroImage ?? "", icon: draft.icon ?? "" };
}

// ---------------------------------------------------------------------------
// Rules, as foresight.kleros.io/create applies them
// ---------------------------------------------------------------------------
const CHILD_BATCH_SIZE = 6;
const MAX_ITEMS = 30;
const PARENT_GAS_BUDGET = 13_000_000;
const MAX_ITEM_TOKEN_BYTES = 31 - "_DOWN".length; // Seer packs a token name into 31 bytes
const LONG_RUN_SECONDS = 30n * 86_400n;
const MAX_SECTION_CHARS = 25_000;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const slug = (name: string) => name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 14);
const itemToken = (item: DraftItem) => item.token?.trim() || slug(item.name);
const itemQuestion = (draft: Draft, item: DraftItem) => item.question?.trim() || draft.itemQuestion.replaceAll("{item}", () => item.name.trim()).trim();

const parentGas = (items: readonly DraftItem[]) => items.reduce((gas, item) => gas + 305_000 + 3_400 * (bytes(item.name.trim()) + bytes(itemToken(item))), 1_000_000);
const fitsOne = (items: readonly DraftItem[]) => items.length <= MAX_ITEMS && parentGas(items) <= PARENT_GAS_BUDGET;
/// Sizes differing by at most one, the larger first, in order.
export function partition<T>(items: readonly T[], parts: number): T[][] {
  const base = Math.floor(items.length / parts);
  const larger = items.length % parts;
  let start = 0;
  return Array.from({ length: parts }, (_, index) => {
    start += base + (index < larger ? 1 : 0);
    return items.slice(start - base - (index < larger ? 1 : 0), start);
  });
}
/// The fewest even parts that each fit one session; undefined when the names are too long for any.
export function partsNeeded(items: readonly DraftItem[]): number | undefined {
  if (items.length < 2) return 1;
  for (let parts = Math.ceil(items.length / MAX_ITEMS); parts <= Math.floor(items.length / 2); parts += 1) if (partition(items, parts).every(fitsOne)) return parts;
  return undefined;
}

/// A moment in UTC, to the minute or second. A bare date or a local time is refused: an hour off is another question.
export function instant(text: string): bigint | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/.test(text)) return null;
  const ms = Date.parse(text);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 16) !== text.slice(0, 16)) return null;
  return BigInt(ms / 1000);
}

// Colours: the app's own sequence and its legibility rule on both themes.
const channel = (value: number) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export function isLegible(color: string) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return false;
  const lit = luminance([1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)));
  return contrast(lit, 1) >= 1.9 && contrast(lit, luminance([0x22, 0x00, 0x50])) >= 1.9;
}
export function defaultColor(index: number): string {
  const hue = (271 + index * 137.508) % 360;
  const rgb = (lightness: number) => [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    return Math.round((lightness - 0.85 * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  });
  let [low, high] = [0, 1];
  for (let step = 0; step < 20; step += 1) {
    const middle = (low + high) / 2;
    if (luminance(rgb(middle)) < 0.2) low = middle;
    else high = middle;
  }
  return `#${rgb((low + high) / 2).map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

type Parent = { marketName: string; outcomes: string[]; tokenNames: string[]; category: string; lang: string; minBond: bigint; openingTime: number };
type Child = { parentOutcomeIndex: bigint; marketName: string; outcomes: string[]; tokenNames: string[]; lowerBound: bigint; upperBound: bigint; minBond: bigint; openingTime: number; category: string; lang: string };
export type Assessment = { issues: string[]; warnings: string[]; parent: Parent; children: Child[]; parts: number | undefined };

const wei = (text: string) => { try { return parseDecimal(text.trim(), "amount"); } catch { return null; } };
/// Reality.eth puts these texts into JSON unescaped (`breaksOracle`), and the unit goes in square brackets.
const brackets = (text: string) => /[[\]]/.test(text);
const invisible = (text: string) => plain(text, Number.MAX_SAFE_INTEGER) !== text.replace(/[\n\r\t]/g, " ").replace(/[^\P{Zs} ]/gu, " ");

export function assess(draft: Draft, now: bigint, options: { needImages: boolean }): Assessment {
  const issues: string[] = [];
  const warnings: string[] = [];
  const late: string[] = [];
  const text = (value: string, what: string) => {
    if (breaksOracle(value)) issues.push(`${what} contains a double quote, a backslash or a line break, which would break the question Reality.eth asks. Remove it.`);
    else if (invisible(value)) issues.push(`${what} contains an invisible or text-direction character. Remove it.`);
  };
  if (!draft.question.trim()) issues.push("the main question is missing (question).");
  else if (brackets(draft.question)) issues.push("the main question contains square brackets, which are kept for the unit.");
  else text(draft.question, "the main question");
  if (draft.question.length > MAX_QUESTION_CHARS) issues.push(`the main question is longer than ${MAX_QUESTION_CHARS} characters.`);
  if (draft.pick !== "one" && draft.pick !== "several") issues.push('pick must be "one" (exactly one item is chosen) or "several" (any number can be chosen). It cannot be changed later.');
  if (draft.items.length < 2) issues.push("a session needs at least two items.");
  const parts = partsNeeded(draft.items);
  if (parts === undefined) issues.push("the item names are too long to fit even when split into several sessions. Shorten the longest ones.");
  else if (parts > 1) issues.push(draft.pick === "several" ? `${draft.items.length} items need ${parts} sessions shown as one group. Use the split-draft command.` : `${draft.items.length} items do not fit one session (at most ${MAX_ITEMS}, fewer with long names), and a decision with one winner cannot be split. Remove or shorten some.`);

  const names = new Map<string, string>();
  const tokens = new Map<string, string>();
  const bond = wei(draft.minBond ?? "0.1");
  if (bond === null || bond === 0n) issues.push("minBond must be above zero (xDAI).");
  const opens = instant(draft.opensForAnswers);
  if (opens === null) issues.push('opensForAnswers must be a UTC time such as "2027-06-30T12:00:00Z": when the decision is known and Reality.eth starts taking answers.');
  else if (opens <= now) issues.push("opensForAnswers is in the past.");
  else if (opens > 4_294_967_295n) issues.push("opensForAnswers is too far in the future.");
  else if (opens - now > LONG_RUN_SECONDS) warnings.push("the session runs for more than 30 days. Everyone's money is tied up until it is resolved.");
  if (opens !== null && opens - now < 3_600n && opens > now) warnings.push("the questions open for answers in less than an hour. Predictions are only useful before that.");

  const unit = draft.unit.trim();
  if (!unit) issues.push("the unit is missing: Reality.eth would be guessing at the scale.");
  else if (brackets(unit) || /\s/.test(unit)) issues.push("the unit is only the symbol, with no brackets or spaces.");
  else text(unit, "the unit");
  if (/[kMBT]$/.test(unit)) warnings.push(`the unit ${plain(unit, 20)} carries a multiplier: the range must be written in the same one. 200 means 200 ${plain(unit, 20)}.`);
  if (draft.itemQuestion.trim() === "" && draft.items.some((item) => !item.question)) issues.push("the question asked about each item is missing (itemQuestion).");
  else if (draft.itemQuestion.trim() !== "" && !draft.itemQuestion.includes("{item}")) issues.push("itemQuestion needs {item} where each item's name goes.");

  const children = draft.items.map((item, index): Child => {
    const name = item.name.trim();
    const what = name ? plain(name, 80) : `item ${index + 1}`;
    if (!name) issues.push(`item ${index + 1} has no name.`);
    else if (/^#\d+$/.test(name)) issues.push(`item ${index + 1} is called ${name}, which reads as an item's number. Give it a name.`);
    else {
      text(name, `the name ${JSON.stringify(what)}`);
      const twin = names.get(name.toLowerCase());
      if (twin) issues.push(`two items are called ${JSON.stringify(what)}.`);
      names.set(name.toLowerCase(), name);
    }
    const token = itemToken(item);
    if (!token) issues.push(`${what} gives no token name. Add "token" with up to ${MAX_ITEM_TOKEN_BYTES} letters, digits or underscores.`);
    else if (!/^[A-Za-z0-9_]+$/.test(token) || bytes(token) > MAX_ITEM_TOKEN_BYTES) issues.push(`the token name of ${what} must be up to ${MAX_ITEM_TOKEN_BYTES} letters, digits or underscores.`);
    else {
      const twin = tokens.get(token.toUpperCase());
      if (twin) issues.push(`${twin} and ${what} get the same token name ${token}. Add a different "token" to one of them.`);
      tokens.set(token.toUpperCase(), what);
    }
    const question = itemQuestion(draft, item);
    if (brackets(question)) issues.push(`the question for ${what} contains square brackets; the unit is added for you.`);
    else if (question) text(question, `the question for ${what}`);
    if (question.length > MAX_QUESTION_CHARS) issues.push(`the question for ${what} is longer than ${MAX_QUESTION_CHARS} characters.`);
    const lowestText = item.lowest ?? draft.lowest;
    const highestText = item.highest ?? draft.highest;
    const [lower, upper] = [wei(lowestText), wei(highestText)];
    if (lower === null) issues.push(`${what}: lowest must be a plain number, zero or above, in quotes.`);
    if (upper === null) issues.push(`${what}: highest must be a plain number in quotes.`);
    if (lower !== null && upper !== null) {
      if (lower >= upper) issues.push(`${what}: lowest must be below highest.`);
      else if (unit === "%" && upper > 100n * WAD) warnings.push(`${what}: the range goes above 100%. Check the scale.`);
    }
    const answered = item.opensForAnswers === undefined ? opens : instant(item.opensForAnswers);
    if (item.opensForAnswers !== undefined && answered === null) issues.push(`${what}: opensForAnswers must be a UTC time such as "2027-12-31T12:00:00Z".`);
    else if (answered !== null && opens !== null && answered < opens) issues.push(`${what} opens for answers before the decision does.`);
    else if (item.opensForAnswers !== undefined && answered !== null && answered - now > LONG_RUN_SECONDS) late.push(what);
    if (item.color !== undefined && !isLegible(item.color)) issues.push(`${what}: the colour must be a six-digit hex such as #7e1bd4 that reads on light and dark. Leave it out for an automatic one.`);
    return { parentOutcomeIndex: BigInt(index), marketName: `${question} [${unit}]`, outcomes: ["DOWN", "UP"], tokenNames: [`${token}_DOWN`, `${token}_UP`], lowerBound: lower ?? 0n, upperBound: upper ?? 0n, minBond: bond ?? 0n, openingTime: Number(answered ?? 0n), category: draft.category ?? "market", lang: draft.language ?? "en_US" };
  });
  for (const [index, item] of draft.items.entries()) {
    const shown = item.shownAs?.trim().toLowerCase();
    if (shown && draft.items.some((other, at) => at !== index && [other.name, other.shownAs ?? ""].some((name) => name.trim().toLowerCase() === shown))) issues.push(`item ${index + 1} is shown as ${named(item.shownAs!.trim())}, which is another item's name.`);
  }
  if (late.length > 0) warnings.push(`the result is known more than 30 days from now for ${late.join(", ")}. Money on a chosen item waits until then.`);
  if (!/^[A-Za-z0-9 _-]{1,40}$/.test(draft.category ?? "market")) issues.push("category is a short word such as market.");
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(draft.language ?? "en_US")) issues.push("language is a code such as en_US.");

  if (!draft.title.trim()) issues.push("the title is missing.");
  if (!draft.description.trim()) issues.push("the description is missing: it is the text under the title on the card.");
  if (!draft.itemName.trim() || !draft.itemNamePlural.trim()) issues.push('itemName and itemNamePlural are missing, for example "Candidate" and "Candidates".');
  const image = (uri: string, what: string) => {
    if (uri === "") (options.needImages ? issues : warnings).push(`${what} is missing. Upload the file to IPFS first and put its ipfs:// link in the draft.`);
    else if (!ipfsPath(uri)) issues.push(`${what} must be an IPFS link: ipfs://<cid> or /ipfs/<cid>.`);
  };
  image(draft.heroImage, "heroImage");
  image(draft.icon, "icon");
  const sections = (list: readonly string[], what: string) => {
    if (list.length > 20) issues.push(`${what} has ${list.length} sections; the most is 20.`);
    if (list.some((body) => body.length > MAX_SECTION_CHARS)) issues.push(`${what} has a section above ${MAX_SECTION_CHARS} characters.`);
  };
  sections(draft.details ?? [], "details");
  for (const [index, item] of draft.items.entries()) {
    sections(item.details ? [item.details] : [], `item ${index + 1}`);
    if ((item.images ?? []).length > 4) issues.push(`item ${index + 1} has more than 4 images.`);
    for (const picture of item.images ?? []) {
      if (!picture.title?.trim()) issues.push(`an image of item ${index + 1} has no title.`);
      image(picture.url ?? "", `an image of item ${index + 1}`);
    }
  }
  if (draft.group) {
    const { key, title, index, count } = draft.group;
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(key) || !title.trim()) issues.push("group needs a key of up to 64 letters, digits, dots or dashes, and a title. Sessions of one group share both.");
    if (count < 2 || count > 100 || index < 0 || index >= count) issues.push("group.index counts from 0 and must be below group.count, which is how many sessions the group has.");
  }

  return {
    issues: [...new Set(issues)],
    warnings: [...new Set(warnings)],
    parts,
    children,
    parent: { marketName: draft.question.trim(), outcomes: draft.items.map((item) => item.name.trim()), tokenNames: draft.items.map(itemToken), category: draft.category ?? "market", lang: draft.language ?? "en_US", minBond: bond ?? 0n, openingTime: Number(opens ?? 0n) },
  };
}

/// The display document the app reads from IPFS (schema version 1), links written the way the app writes them.
export function metadataDocument(draft: Draft) {
  const markdown = (list: readonly (string | undefined)[]) => list.map((body) => body?.trim() ?? "").filter(Boolean).map((body) => ({ type: "markdown", body }));
  return {
    schemaVersion: 1,
    session: { title: draft.title.trim(), description: draft.description.trim(), heroImage: ipfsPath(draft.heroImage), icon: ipfsPath(draft.icon), itemName: draft.itemName.trim(), itemNamePlural: draft.itemNamePlural.trim(), blocks: markdown(draft.details ?? []) },
    ...(draft.group ? { group: { key: draft.group.key, title: draft.group.title, index: draft.group.index, count: draft.group.count } } : {}),
    children: draft.items.map((item, index) => ({
      outcomeIndex: index,
      displayName: item.shownAs?.trim() || item.name.trim(),
      color: item.color ?? defaultColor(index),
      blocks: [...markdown([item.details]), ...(item.images ?? []).map(({ title, url }) => ({ type: "image", label: title.trim(), url: ipfsPath(url) }))],
    })),
  };
}

const draftView = (draft: Draft, a: Assessment) => ({
  question: fullText(a.parent.marketName),
  pick: draft.pick === "several" ? "several items can be chosen" : "exactly one item is chosen",
  title: plain(draft.title, 200),
  opensForAnswers: a.parent.openingTime ? new Date(a.parent.openingTime * 1000).toISOString() : null,
  minBondXdai: fmt(a.parent.minBond),
  group: draft.group ? { title: plain(draft.group.title, 200), part: draft.group.index + 1, of: draft.group.count } : null,
  items: a.children.map((child, index) => ({ index, name: plain(a.parent.outcomes[index], 200), token: a.parent.tokenNames[index], question: fullText(child.marketName), lowest: fmt(child.lowerBound), highest: fmt(child.upperBound), opensForAnswers: child.openingTime ? new Date(child.openingTime * 1000).toISOString() : null })),
});
const readDraft = async (args: Args) => parseDraft(await readText(args.need("--draft"), "draft"));

// ---------------------------------------------------------------------------
// validate / split-draft
// ---------------------------------------------------------------------------
async function validate(args: Args): Promise<Output> {
  const draft = await readDraft(args);
  const out = args.get("--metadata-out");
  const output = newOutput("foresight-draft");
  const a = assess(draft, BigInt(Math.floor(Date.now() / 1000)), { needImages: out !== undefined });
  output.draft = draftView(draft, a);
  output.blocking.push(...a.issues);
  output.warnings.push(...a.warnings, "Nothing in a session can be changed or deleted after it is created: not the questions, the items, the range, the dates or this text.");
  output.ok = a.issues.length === 0;
  output.transactionsToCreate = a.children.length <= CHILD_BATCH_SIZE ? 1 : 1 + Math.ceil(a.children.length / CHILD_BATCH_SIZE);
  if (out !== undefined && output.ok) {
    await writeNew(out, JSON.stringify(metadataDocument(draft)));
    output.metadataFile = out;
    output.nextStep = `Upload ${out} to IPFS unchanged (kleros-ipfs-upload), then run create with --metadata-uri ipfs://<its link>.`;
  } else if (output.ok) {
    const missing = [...(draft.heroImage === "" ? ["heroImage"] : []), ...(draft.icon === "" ? ["icon"] : [])];
    output.nextStep = missing.length > 0
      ? `NOT READY YET: ${missing.join(" and ")} missing. Show the rest to the user, add the image link(s), then run validate again.`
      : "The draft passes the check. Show it to the user. When it is agreed, run validate again with --metadata-out <file> to write its display document.";
  }
  return output;
}

async function splitDraft(args: Args): Promise<Output> {
  const draft = await readDraft(args);
  const output = newOutput("foresight-split-draft");
  const parts = partsNeeded(draft.items);
  if (draft.group) throw new Error("this draft is already one part of a group");
  if (draft.pick !== "several") throw new Error('only a draft with pick "several" can be split: a decision with one winner split in two has two winners');
  if (parts === undefined) throw new Error("the item names are too long to fit even when split. Shorten the longest ones.");
  if (parts === 1) throw new Error("this draft fits one session; nothing to split");
  const questions = args.list("--question").map((question) => question.trim());
  output.parts = partition(draft.items, parts).map((items, index) => ({ part: index + 1, items: items.map((item) => plain(item.name, 120)), question: questions[index] ? plain(questions[index]) : null }));
  if (questions.length !== parts || new Set(questions.map((question) => question.toLowerCase())).size !== parts) {
    output.blocking.push(`this draft becomes ${parts} sessions. Give one different main question for each, in order, with --question, so each part says which items it covers.`);
    output.ok = false;
    return output;
  }
  const group = { key: randomBytes(16).toString("hex"), title: draft.title.trim() || draft.question.trim(), count: parts };
  const files: string[] = [];
  for (const [index, items] of partition(draft.items, parts).entries()) {
    const file = `${args.need("--out")}-${index + 1}.json`;
    await writeNew(file, `${JSON.stringify({ ...draft, question: questions[index], items, group: { key: group.key, title: group.title, index, count: group.count } }, null, 2)}\n`);
    files.push(file);
  }
  output.files = files;
  output.nextStep = "Each file is one session. Validate, upload and create them one by one, all from the same address: the app shows them as one group.";
  return output;
}

// ---------------------------------------------------------------------------
// create / add-children
// ---------------------------------------------------------------------------
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
async function served(uri: string): Promise<string | null> {
  try {
    const response = await fetch(`${IPFS_GATEWAY}${ipfsPath(uri)}`, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(20_000) });
    return response.ok ? null : `the gateway answered ${response.status}`;
  } catch (error) {
    return shortError(error);
  }
}
/// Blocks unless the uploaded document is the one this draft makes.
async function checkMetadata(draft: Draft, uri: string, output: Output) {
  let found: unknown;
  try {
    found = await fetchJson(uri);
  } catch (error) {
    output.blocking.push(`the display document could not be read back from IPFS (${shortError(error)}). A new upload can take a few minutes; try again before creating anything.`);
    return;
  }
  if (!sameJson(found, metadataDocument(draft))) output.blocking.push("the document at --metadata-uri is not the one this draft makes. Run validate --metadata-out again and upload that file.");
  else output.checks.push({ name: "metadata", status: "ok", detail: "The display document on IPFS is the one this draft makes." });
  const pictures: [string, string][] = [["heroImage", draft.heroImage], ["icon", draft.icon], ...draft.items.flatMap((item) => (item.images ?? []).map(({ title, url }): [string, string] => [`the image ${JSON.stringify(plain(title, 80))}`, url]))];
  const missing = (await Promise.all(pictures.map(async ([what, link]) => { const reason = await served(link); return reason && `${what}: ${reason}`; }))).filter(Boolean);
  if (missing.length > 0) output.blocking.push(`images that IPFS does not serve: ${missing.join("; ")}.`);
}
const batchesOf = (children: readonly Child[]) => Array.from({ length: Math.ceil(children.length / CHILD_BATCH_SIZE) }, (_, index) => children.slice(index * CHILD_BATCH_SIZE, (index + 1) * CHILD_BATCH_SIZE));
const childBatchTx = (id: bigint, batch: readonly Child[]): Tx => ({
  label: `Create the markets of items ${batch[0].parentOutcomeIndex + 1n} to ${batch.at(-1)!.parentOutcomeIndex + 1n}`,
  to: at("sessionFactory"),
  data: encodeFunctionData({ abi: sessionFactoryAbi, functionName: "deploySessionChildBatch", args: [id, batch] }),
});

async function create(args: Args): Promise<Output> {
  const draft = await readDraft(args);
  const uri = ipfsPath(args.need("--metadata-uri"));
  if (!uri) throw new CliError("--metadata-uri must be an IPFS link: ipfs://<cid> or /ipfs/<cid>", "usage");
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-create", ["sessionFactory"]);
  delete output.tradeWallet;
  delete output.balances;
  const a = assess(draft, block.timestamp, { needImages: true });
  output.draft = draftView(draft, a);
  output.metadataUri = uri;
  output.blocking.push(...a.issues);
  output.warnings.push(...a.warnings);
  await checkMetadata(draft, uri, output);
  const twin = (await allSessions(chain)).find((session) => same(session.deployer, owner) && ipfsPath(session.metadataUri) === uri);
  if (twin) output.blocking.push(`${owner} already created session ${twin.id} with this display document.${twin.completedAt === 0n ? ` It is not complete: run add-items --session ${twin.id}.` : " Creating it again would make a second, separate session."}`);
  if (a.issues.length > 0) {
    output.ok = false;
    return output;
  }
  const atomic = a.children.length <= CHILD_BATCH_SIZE;
  const tx: Tx = atomic
    ? { label: "Create the session with all its markets", to: at("sessionFactory"), data: encodeFunctionData({ abi: sessionFactoryAbi, functionName: "deploySession", args: [{ parent: a.parent, children: a.children, multiCategoricalParent: draft.pick === "several", metadataUri: uri }] }) }
    : { label: "Create the session's main market", to: at("sessionFactory"), data: encodeFunctionData({ abi: sessionFactoryAbi, functionName: "openPhasedSession", args: [a.parent, draft.pick === "several", uri] }) };
  output.warnings.push("This is permanent. Nothing in a session can be changed or deleted once it is created.");
  if (!atomic) output.warnings.push(`${a.children.length} items take ${1 + batchesOf(a.children).length} transactions: this one, then add-items for the rest. Until every item is added nobody can predict on it.`);
  await finish({ chain, output, from: owner, txs: [tx], scope: sessionScope([], state, { creates: true }), block, expiresAt, approved });
  if (output.transactions) output.afterwards = `Get the new session's number from foresight.ts receipt --tx <hash>.${atomic ? " Then add liquidity, or nobody can predict." : " Then run add-items."}`;
  return output;
}

async function addItems(args: Args): Promise<Output> {
  const draft = await readDraft(args);
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-add-items", [...READ_CONTRACTS]);
  delete output.tradeWallet;
  delete output.balances;
  if (!/^\d{1,9}$/.test(args.need("--session"))) throw new CliError("--session is the session's number", "usage");
  const raw = await rawSession(chain, BigInt(args.need("--session")));
  const session = await loadSession(chain, raw);
  const a = assess(draft, block.timestamp, { needImages: true });
  output.session = { id: session.id, question: fullText(session.question), items: session.items.length, of: Number(session.expectedChildCount) };
  output.warnings.push(CREATOR_TEXT);
  output.draft = draftView(draft, a);
  output.blocking.push(...a.issues);
  output.warnings.push(...a.warnings);
  if (!same(session.deployer, owner)) output.blocking.push(`only ${getAddress(session.deployer)}, who opened session ${session.id}, can add its items.`);
  if (session.completedAt !== 0n) output.blocking.push(`session ${session.id} already has all its items.`);
  if (session.question !== a.parent.marketName || !sameJson(session.outcomes, a.parent.outcomes) || session.multi !== (draft.pick === "several") || session.reality.opensAt !== BigInt(a.parent.openingTime)) output.blocking.push(`the draft is not the one session ${session.id} was opened with: its question, items, pick or date differ.`);
  if (!session.metadata) output.blocking.push(`the session's display document could not be read (${session.metadataError}); try again.`);
  else if (!sameJson(session.metadata.document, metadataDocument(draft))) output.blocking.push(`the display document of session ${session.id} is not the one this draft makes.`);
  for (const item of session.items) if (item.question !== a.children[item.index]?.marketName) output.blocking.push(`item ${item.index + 1} is already on chain with another question: ${JSON.stringify(plain(item.question))}.`);
  if (output.blocking.length > 0) {
    output.ok = false;
    return output;
  }
  const txs = batchesOf(a.children.slice(session.items.length)).map((batch) => childBatchTx(session.id, batch));
  output.warnings.push("Send them in this order and wait for each one: the contract only takes the next items in line.");
  return (await finish({ chain, output, from: owner, txs, scope: sessionScope([session], state, { creates: true }), block, expiresAt, approved })).output;
}

// ---------------------------------------------------------------------------
// Liquidity: one full-range position on each item's UP and DOWN pool
// ---------------------------------------------------------------------------
const NEW_POOL_TICK_SPACING = 60;
const MIN_START = WAD / 100n;
const MAX_START = WAD - MIN_START;
/// UP and DOWN prices add up to about 1; the pools' fees keep them a few percent apart.
const MAX_SUM_GAP = WAD / 10n;
/// A pool with less than 1/THIN_SHARE of the liquidity being added counts as empty.
const THIN_SHARE = 100n;
const Q96 = 1n << 96n;
const MAX_UINT128 = (1n << 128n) - 1n;
const fullRange = (spacing: number) => {
  const tick = 887_272 - (887_272 % spacing);
  return { tickLower: -tick, tickUpper: tick };
};
const liquidity0 = (price: bigint, high: bigint, amount: bigint) => (amount * ((price * high) / Q96)) / (high - price);
const liquidity1 = (low: bigint, price: bigint, amount: bigint) => (amount * Q96) / (price - low);

/// What a mint of `desired0`/`desired1` at `price` adds, and pulls from the wallet.
export function mintAt(price: bigint, low: bigint, high: bigint, desired0: bigint, desired1: bigint) {
  const liquidity = minOf(liquidity0(price, high, desired0), liquidity1(low, price, desired1));
  return { liquidity, amount0: amount0Delta(price, high, liquidity, true), amount1: amount1Delta(low, price, liquidity, true) };
}

type PoolMint = { token0: Address; token1: Address; outcomeIsToken0: boolean; tickLower: number; tickUpper: number; sqrtPriceX96: bigint; create: boolean; liquidity: bigint; amount0: bigint; amount1: bigint; amount0Min: bigint; amount1Min: bigint };
type PoolSlot = { outcome: Address; outcomeIsToken0: boolean; sqrtPriceX96: bigint; create: boolean; live: boolean; tickLower: number; tickUpper: number; low: bigint; high: bigint };

function poolSlot(outcome: Address, underlying: Address, priceWad: bigint, pool: Pool | null): PoolSlot {
  const outcomeIsToken0 = BigInt(outcome) < BigInt(underlying);
  const create = pool === null || pool.sqrtPriceX96 === 0n;
  const live = isLive(pool);
  const range = fullRange(create ? NEW_POOL_TICK_SPACING : pool!.tickSpacing);
  return { outcome, outcomeIsToken0, create, live, sqrtPriceX96: create ? sqrtFromPrice(priceWad, outcomeIsToken0) : pool!.sqrtPriceX96, ...range, low: sqrtPriceAtTick(range.tickLower), high: sqrtPriceAtTick(range.tickUpper) };
}
/// The item-token side of a mint whose UP or DOWN side is `outcomeAmount`.
const underlyingNeed = (slot: PoolSlot, outcomeAmount: bigint) => slot.outcomeIsToken0
  ? amount1Delta(slot.low, slot.sqrtPriceX96, liquidity0(slot.sqrtPriceX96, slot.high, outcomeAmount), true)
  : amount0Delta(slot.sqrtPriceX96, slot.high, liquidity1(slot.low, slot.sqrtPriceX96, outcomeAmount), true);

function poolMint(slot: PoolSlot, underlying: Address, outcomeAmount: bigint, underlyingAmount: bigint): PoolMint {
  const { low, high, sqrtPriceX96, outcomeIsToken0 } = slot;
  const [desired0, desired1] = outcomeIsToken0 ? [outcomeAmount, underlyingAmount] : [underlyingAmount, outcomeAmount];
  const { liquidity, amount0, amount1 } = mintAt(sqrtPriceX96, low, high, desired0, desired1);
  // An empty pool costs nothing to move, so it must still be at that price, within one tick; one that trades may have moved.
  const moved = (ticks: number) => mintAt((sqrtPriceX96 * sqrtPriceAtTick(ticks)) / Q96, low, high, amount0, amount1);
  const [amount0Min, amount1Min] = slot.live ? [less(amount0, LIQUIDITY_SLIPPAGE_BPS), less(amount1, LIQUIDITY_SLIPPAGE_BPS)] : [moved(1).amount0, moved(-1).amount1];
  if (amount0Min <= 0n || amount1Min <= 0n) throw new Error("the amount is too small to add as liquidity");
  const [token0, token1] = outcomeIsToken0 ? [slot.outcome, underlying] : [underlying, slot.outcome];
  return { token0, token1, outcomeIsToken0, tickLower: slot.tickLower, tickUpper: slot.tickUpper, sqrtPriceX96, create: slot.create, liquidity, amount0, amount1, amount0Min, amount1Min };
}

export type LiquidityPlan = { depth: bigint; split: bigint; mints: Record<Side, PoolMint> };
/// Half of `depth` becomes UP + DOWN; the other half backs the two pools in item tokens.
export function planLiquidity(item: Item, pools: Record<Side, Pool | null>, startWad: bigint, depth: bigint): LiquidityPlan {
  const split = depth / 2n;
  const slots = { up: poolSlot(item.tokens.up, item.underlying, startWad, pools.up), down: poolSlot(item.tokens.down, item.underlying, WAD - startWad, pools.down) };
  const needs = { up: underlyingNeed(slots.up, split), down: underlyingNeed(slots.down, split) };
  const budget = depth - split;
  const needed = needs.up + needs.down;
  const upShare = needed <= budget ? needs.up : (budget * needs.up) / needed;
  const downShare = needed <= budget ? needs.down : budget - upShare;
  return { depth, split, mints: { up: poolMint(slots.up, item.underlying, split, upShare), down: poolMint(slots.down, item.underlying, split, downShare) } };
}

function liquidityCalls(item: Item, plan: LiquidityPlan, recipient: Address, deadline: bigint, sides: readonly Side[], first: boolean): Call[] {
  const pulls = new Map<Address, bigint>();
  const calls: Hex[] = [];
  for (const side of sides) {
    const mint = plan.mints[side];
    for (const [token, amount] of [[mint.token0, mint.amount0], [mint.token1, mint.amount1]] as const) pulls.set(token, (pulls.get(token) ?? 0n) + amount);
    if (mint.create) calls.push(encodeFunctionData({ abi: positionManagerAbi, functionName: "createAndInitializePoolIfNecessary", args: [mint.token0, mint.token1, mint.sqrtPriceX96] }));
    calls.push(encodeFunctionData({ abi: positionManagerAbi, functionName: "mint", args: [{ token0: mint.token0, token1: mint.token1, tickLower: mint.tickLower, tickUpper: mint.tickUpper, amount0Desired: mint.amount0, amount1Desired: mint.amount1, amount0Min: mint.amount0Min, amount1Min: mint.amount1Min, recipient, deadline }] }));
  }
  return [
    ...(first ? splitCalls(item.market, item.underlying, plan.split) : []),
    ...[...pulls].map(([token, amount]) => approve(token, at("positionManager"), amount)),
    { to: at("positionManager"), data: encodeFunctionData({ abi: positionManagerAbi, functionName: "multicall", args: [calls] }) },
    // A mint can take less than it was allowed: nothing stays approved.
    ...[...pulls].map(([token]) => approve(token, at("positionManager"), 0n)),
  ];
}

/// `"<item>=<number>"` flags as a map from item index to the number's text.
function perItem(session: Session, flags: readonly string[], name: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const raw of flags) {
    const cut = raw.lastIndexOf("=");
    if (cut < 1) throw new CliError(`${name} must be '#<index>=<number>'`, "usage");
    const item = findItem(session, raw.slice(0, cut));
    if (found.has(item.index)) throw new CliError(`${name} names ${named(item.label, 80)} twice`, "usage");
    found.set(item.index, raw.slice(cut + 1).trim());
  }
  return found;
}

async function addLiquidity(args: Args): Promise<Output> {
  const amount = args.amount("--amount")!;
  if (amount === 0n) throw new CliError("--amount must be above zero", "usage");
  const pay = args.get("--pay") ?? "sdai";
  if (pay !== "sdai" && pay !== "xdai") throw new CliError("--pay is sdai or xdai", "usage");
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-add-liquidity", [...READ_CONTRACTS, "gnosisRouter", "positionManager", "sDaiAdapter"]);
  const [session] = await loadSessions(args, chain);
  const { blocking, warnings } = output;
  if (session.hiddenInApp) warnings.unshift(TEST_SESSION(session.id));
  output.session = { id: session.id, question: fullText(session.question) };
  output.warnings.push(CREATOR_TEXT);
  if (session.completedAt === 0n) blocking.push(`session ${session.id} is not complete: ${STATUS_NOTES.incomplete}.`);
  if (session.payouts || session.reality.finalized) blocking.push(`session ${session.id}'s decision is final. Money added now goes to whoever trades on the known result.`);
  else if (block.timestamp >= session.reality.opensAt) blocking.push(`session ${session.id}'s decision is already open for answers. Money added now goes to whoever already knows the result.`);
  if (blocking.length > 0) {
    output.ok = false;
    return output;
  }
  const caught = traps(session);
  if (caught.whole.length > 0) {
    blocking.push(...caught.whole);
    output.ok = false;
    return output;
  }
  const starts = perItem(session, args.list("--start"), "--start");
  const depths = perItem(session, args.list("--item-amount"), "--item-amount");
  const funds = await fundTradeWallet(chain, state, pay, amount);
  blocking.push(...funds.blocking);

  const batches: Tx[] = [];
  const rows = await Promise.all(session.items.map(async (item) => ({ item, pools: await itemPools(chain, item) })));
  const items: Record<string, unknown>[] = [];
  for (const { item, pools } of rows) {
    const name = itemRef(item);
    const leaveOut = `--item-amount '#${item.index}=0'`;
    const typed = depths.get(item.index);
    const depth = typed === undefined ? funds.cash : usage(() => parseDecimal(typed, `--item-amount for ${name}`));
    if (depth > funds.cash) throw new Error(`${name} cannot get ${fmt(depth)}: every item gets at most the whole amount, ${fmt(funds.cash)} sDAI`);
    if (depth === 0n) {
      items.push({ index: item.index, item: plain(item.label, 120), adds: "0", note: "left without liquidity: nobody can predict on it" });
      continue;
    }
    const problems = caught.items.get(item.index) ?? [];
    if (problems.length > 0) {
      blocking.push(...problems.map((problem) => `${problem} Leave it out with ${leaveOut}.`));
      continue;
    }
    // The pool with more money in it sets the price: one with little costs little to move.
    const deeper: Side | null = isLive(pools.up) && isLive(pools.down) ? (pools.down.liquidity > pools.up.liquidity ? "down" : "up") : isLive(pools.up) ? "up" : isLive(pools.down) ? "down" : null;
    const traded = deeper === null ? null : { pool: pools[deeper]!, side: deeper };
    const live = traded !== null;
    const start = starts.get(item.index);
    const unit = item.unit ? ` ${plain(item.unit, 20)}` : "";
    let startWad: bigint;
    if (live) {
      const price = priceFromSqrt(traded.pool.sqrtPriceX96, traded.pool.outcomeIsToken0);
      startWad = traded.side === "up" ? price : WAD - price;
      const now = `${near(estimateForPrice(startWad, item.lower, item.upper))}${unit}`;
      // Anyone can open a pool with a little money at any price. Adding to a wrong one hands the difference to whoever trades next.
      if (isLive(pools.up) && isLive(pools.down)) {
        const [upPrice, downPrice] = [priceFromSqrt(pools.up.sqrtPriceX96, pools.up.outcomeIsToken0), priceFromSqrt(pools.down.sqrtPriceX96, pools.down.outcomeIsToken0)];
        const sum = upPrice + downPrice;
        if (sum > WAD + MAX_SUM_GAP || sum < WAD - MAX_SUM_GAP) {
          blocking.push(`${name}: its two pools disagree. UP costs ${near(upPrice)} and DOWN ${near(downPrice)}; together they should be about 1. Money added now goes to whoever corrects them. Wait until they agree, or leave it out with ${leaveOut}.`);
          continue;
        }
      }
      if (start !== undefined) {
        const asked = usage(() => parseDecimal(start, `--start for ${name}`));
        if ((maxOf(asked, estimateForPrice(startWad, item.lower, item.upper)) - minOf(asked, estimateForPrice(startWad, item.lower, item.upper))) * 100n > item.upper - item.lower) {
          blocking.push(`${name} already trades at ${now}, not at the ${fmt(asked)} of --start, and liquidity goes in at the price that is there. If the user is happy with ${now}, leave out --start for it.`);
          continue;
        }
      }
    } else {
      // Pools everyone left keep their last price, and money goes in at that one.
      const kept = (side: Side) => { const pool = pools[side]; return pool && pool.sqrtPriceX96 > 0n ? priceFromSqrt(pool.sqrtPriceX96, pool.outcomeIsToken0) : null; };
      const [oldUp, oldDown] = [kept("up"), kept("down")];
      const old = oldUp ?? (oldDown === null ? null : WAD - minOf(WAD, oldDown));
      const shown = old === null ? null : near(estimateForPrice(old, item.lower, item.upper));
      if (start === undefined) {
        blocking.push(shown !== null ? `${name} has no market price: its pools are empty and still hold ${shown}. If the creator wants to start there, use --start '#${item.index}=${shown}'. For any other start, use the app.` : `${name} has no market price yet: give the creator's own starting estimate with --start '#${item.index}=<number>' (${fmt(item.lower)} to ${fmt(item.upper)}${unit}).`);
        continue;
      }
      const value = usage(() => parseDecimal(start, `--start for ${name}`));
      if (value < item.lower || value > item.upper) throw new Error(`--start for ${name} must be between ${fmt(item.lower)} and ${fmt(item.upper)}`);
      startWad = ((value - item.lower) * WAD) / (item.upper - item.lower);
      if (old !== null) {
        const instead = `This skill does not move it: use the app, or leave the item out with ${leaveOut}.`;
        const gap = oldUp !== null && oldDown !== null ? maxOf(oldUp + oldDown, WAD) - minOf(oldUp + oldDown, WAD) : 0n;
        const far = (maxOf(old, startWad) - minOf(old, startWad)) * 100n > WAD;
        // Empty pools cost nothing to move, so both must sit where the start says, within 1%.
        const split = gap * 100n > WAD;
        if (split) blocking.push(`${name}'s pools are empty and their old prices disagree (UP ${near(oldUp!)}, DOWN ${near(oldDown!)}; together they should be 1, within 1%). ${instead}`);
        else if (far) blocking.push(`${name}'s pools are empty but still hold an old price: ${shown}. Money can go in at that one, if it is what the creator wants: --start '#${item.index}=${shown}'. ${instead}`);
        else warnings.push(`${name}'s pools are empty and keep their old price, ${shown}. The money goes in at that one.`);
        if (split || far) continue;
        startWad = old;
      }
    }
    if (startWad < MIN_START || startWad > MAX_START) {
      blocking.push(`${name}: the price sits within 1% of one end of the range (${near(estimateForPrice(startWad, item.lower, item.upper))}). Liquidity there is not supported; ${live || pools.up ? "use the app" : "choose a start further inside"}.`);
      continue;
    }
    const plan = planLiquidity(item, pools, startWad, depth);
    // A pool holding less than 1% of what this adds costs next to nothing to move, and liquidity goes in at its price.
    const thin = (side: Side) => { const pool = pools[side]; return pool !== null && pool.sqrtPriceX96 > 0n && pool.liquidity * THIN_SHARE < plan.mints[side].liquidity; };
    const at = near(estimateForPrice(startWad, item.lower, item.upper));
    if (live && start === undefined) {
      if (thin(traded.side)) {
        blocking.push(`${name}'s pools hold less than 1% of what this adds, so their price, ${at}${unit}, is not a market price. If the creator wants to start there, use --start '#${item.index}=${at}'. For any other start, use the app.`);
        continue;
      }
      warnings.push(`${name} already trades at ${at}${unit}, and the money goes in at that price. Anyone can set it with a small trade: check that it makes sense.`);
    }
    const stale = (["up", "down"] as const).map((side) => {
      if (!thin(side)) return null;
      const pool = pools[side]!;
      const [price, want] = [priceFromSqrt(pool.sqrtPriceX96, pool.outcomeIsToken0), side === "up" ? startWad : WAD - startWad];
      return (maxOf(price, want) - minOf(price, want)) * 100n > WAD ? { side, price, want, empty: pool.liquidity === 0n } : null;
    }).find((each) => each !== null);
    if (stale) {
      blocking.push(`${name}: its ${stale.side.toUpperCase()} pool holds ${stale.empty ? "no money" : "less than 1% of what this adds"} but keeps the price ${near(stale.price)}, while the start needs ${near(stale.want)}. Liquidity would go in at that price, and the difference to whoever trades first. This skill does not move it: use the app, or leave the item out with ${leaveOut}.`);
      continue;
    }
    const creates = Number(plan.mints.up.create) + Number(plan.mints.down.create);
    // Creating a pool costs about 7M gas, so two of them fill a transaction.
    batches.push(batchTx(state.executor, liquidityCalls(item, plan, state.executor, expiresAt, ["up", "down"], true), `Add liquidity for ${name}${creates > 0 ? ` (creates ${creates} pool${creates > 1 ? "s" : ""})` : ""}`));
    const used = (side: Side) => { const m = plan.mints[side]; return m.outcomeIsToken0 ? { own: m.amount0, item: m.amount1 } : { own: m.amount1, item: m.amount0 }; };
    const [upUsed, downUsed] = [used("up"), used("down")];
    items.push({
      index: item.index,
      item: plain(item.label, 120),
      startsAt: `${near(estimateForPrice(startWad, item.lower, item.upper))}${item.unit ? ` ${plain(item.unit, 20)}` : ""}`,
      priceFrom: live ? "the market" : plan.mints.up.create && plan.mints.down.create ? "--start" : "the empty pools",
      upPrice: near(priceFromSqrt(plan.mints.up.sqrtPriceX96, plan.mints.up.outcomeIsToken0)),
      downPrice: near(priceFromSqrt(plan.mints.down.sqrtPriceX96, plan.mints.down.outcomeIsToken0)),
      adds: fmt(depth),
      upPool: `${show(upUsed.own)} UP + ${show(upUsed.item)} item tokens`,
      downPool: `${show(downUsed.own)} DOWN + ${show(downUsed.item)} item tokens`,
      leftInTradeWallet: `${show(plan.split - upUsed.own)} UP, ${show(plan.split - downUsed.own)} DOWN, ${show(funds.cash - plan.split - upUsed.item - downUsed.item)} item tokens`,
    });
  }
  output.items = items;
  output.funding = { amount: `${fmt(funds.cash)} sDAI`, fromTradeWallet: `${fmt(funds.fromTradeWallet)} sDAI`, fromOwnWallet: funds.fromOwnWallet };
  if (batches.length === 0 || blocking.length > 0) {
    if (blocking.length === 0) blocking.push("every item was left out, so there is nothing to add.");
    output.ok = false;
    return output;
  }
  warnings.push("Liquidity can lose money: people who know better trade against it. Take it out before the questions open for answers, or the known result drains it.");
  const txs = [...funds.txs, batchTx(state.executor, splitCalls(session.parentMarket, at("sDai"), funds.cash), `Turn ${fmt(funds.cash)} sDAI into tokens of every item`), ...batches];
  return (await finish({ chain, output, from: owner, txs, scope: sessionScope([session], state), block, expiresAt, approved })).output;
}

async function removeLiquidity(args: Args): Promise<Output> {
  const { chain, owner, output, block, state, approved, expiresAt } = await walletCommand(args, "foresight-remove-liquidity", [...READ_CONTRACTS, "positionManager"]);
  const [session] = await loadSessions(args, chain);
  const fromOwn = holderFlag(args) === "wallet";
  const holder = fromOwn ? owner : state.executor;
  const scope = sessionScope([session], state);
  const only = args.has("--item") ? new Set(args.list("--item").map((name) => findItem(session, name).index)) : null;
  const [mine, others] = await Promise.all([liquidityPositions(chain, holder, scope.tokens), liquidityPositions(chain, fromOwn ? state.executor : owner, scope.tokens)]);
  output.session = { id: session.id, question: fullText(session.question) };
  output.warnings.push(CREATOR_TEXT);
  if (others.length > 0) output.warnings.push(`the ${fromOwn ? "trade wallet" : "own wallet"} also has ${others.length} position(s) in this session: run this again with --holder ${fromOwn ? "trade-wallet" : "wallet"}.`);
  const removed: Record<string, unknown>[] = [];
  const dust: string[] = [];
  const txs: Tx[] = [];
  for (const item of session.items) {
    if (only && !only.has(item.index)) continue;
    const pools = await itemPools(chain, item);
    const calls: Hex[] = [];
    for (const side of ["up", "down"] as const) {
      const pool = pools[side];
      const pair = [item.tokens[side], item.underlying];
      for (const position of mine.filter((p) => pair.some((t) => same(t, p.token0)) && pair.some((t) => same(t, p.token1)))) {
        if (!pool) throw new Error(`position ${position.tokenId} has no pool`);
        const { amount0, amount1, min0, min1, dust: worthless } = positionOut(position, pool);
        if (worthless) {
          dust.push(`position ${position.tokenId} (${itemRef(item)}, ${side.toUpperCase()} pool)`);
          continue;
        }
        if (position.liquidity > 0n) calls.push(encodeFunctionData({ abi: positionManagerAbi, functionName: "decreaseLiquidity", args: [{ tokenId: position.tokenId, liquidity: position.liquidity, amount0Min: min0, amount1Min: min1, deadline: expiresAt }] }));
        calls.push(
          encodeFunctionData({ abi: positionManagerAbi, functionName: "collect", args: [{ tokenId: position.tokenId, recipient: holder, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 }] }),
          encodeFunctionData({ abi: positionManagerAbi, functionName: "burn", args: [position.tokenId] }),
        );
        const [own, other] = pool.outcomeIsToken0 ? [amount0, amount1] : [amount1, amount0];
        removed.push({ index: item.index, item: plain(item.label, 120), position: position.tokenId, returns: `about ${show(own)} ${side.toUpperCase()} + ${show(other)} item tokens, plus earned fees` });
      }
    }
    if (calls.length === 0) continue;
    const call: Call = { to: at("positionManager"), data: encodeFunctionData({ abi: positionManagerAbi, functionName: "multicall", args: [calls] }) };
    const label = `Take out the liquidity for ${itemRef(item)}`;
    txs.push(fromOwn ? { label, ...call } : batchTx(state.executor, [call], label));
  }
  output.removed = removed;
  if (dust.length > 0) output.warnings.push(`left alone, as they hold next to nothing (anyone can send such a position to a wallet): ${dust.join(", ")}.`);
  if (txs.length === 0) {
    output.blocking.push(`the ${fromOwn ? "wallet" : "trade wallet"} has no liquidity position${only ? " for these items" : ""} in session ${session.id}${dust.length > 0 ? " worth taking out" : ""}.`);
    output.ok = false;
    return output;
  }
  output.afterwards = `The tokens come back to the ${fromOwn ? "wallet" : "trade wallet"}. To turn complete sets into sDAI, run foresight.ts merge --session ${session.id}; what is left over pays out with redeem once the session is resolved.`;
  return (await finish({ chain, output, from: owner, txs, scope, block, expiresAt, approved })).output;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const USAGE = `usage: foresight-create.ts <command> [flags]      create and run Kleros Foresight sessions on Gnosis (chain ${CHAIN_ID})

files only:
  validate   --draft <file> [--metadata-out <file>]        check a draft; write its display document for IPFS
  split-draft --draft <file> --question "<q1>" --question "<q2>" … --out <prefix>
                                                           a draft too large for one session, as a group

prepare (review first; transactions only with --approved):
  create     --draft <file> --metadata-uri ipfs://<…> --address <0x…>
  add-items  --session <id> --draft <file> --address <0x…> the rest of a session with more than ${CHILD_BATCH_SIZE} items
  add-liquidity    --session <id> --amount <n> [--pay sdai|xdai] --start '#<index>=<estimate>' …
                   [--item-amount '#<index>=<n>' …] --address <0x…>
  remove-liquidity --session <id> --address <0x…> [--item <name> …] [--holder trade-wallet|wallet]

Every command takes --human (review text instead of JSON); the prepare commands take --rpc-url <url>.

A prepare command first prints a review with an approval code, valid ${Number(APPROVAL_SECONDS) / 60} minutes. Show it to the user. After a
clear yes, run the same command with --approved <code>: it prints the transactions only if they are exactly the approved ones.
Nothing is ever signed, sent or uploaded. Check what was sent with foresight.ts receipt --tx <hash> (${EXPLORER}).

exit: 0 ok · 2 completed but blocked (ok:false, see "blocking") · 1 error ({"ok":false,"error","kind"}) · 64 usage error`;

const PREPARE = ["--rpc-url", "--address", "--approved"];
export const FLAGS: Flags = {
  validate: { value: ["--draft", "--metadata-out"], boolean: ["--human"], required: ["--draft"] },
  "split-draft": { value: ["--draft", "--out"], list: ["--question"], boolean: ["--human"], required: ["--draft", "--out"] },
  create: { value: [...PREPARE, "--draft", "--metadata-uri"], boolean: ["--human"], required: ["--draft", "--metadata-uri", "--address"] },
  "add-items": { value: [...PREPARE, "--session", "--draft"], boolean: ["--human"], required: ["--session", "--draft", "--address"] },
  "add-liquidity": { value: [...PREPARE, "--session", "--amount", "--pay"], list: ["--start", "--item-amount"], boolean: ["--human"], required: ["--session", "--amount", "--address"] },
  "remove-liquidity": { value: [...PREPARE, "--session", "--holder"], list: ["--item"], boolean: ["--human"], required: ["--session", "--address"] },
};

type Line = (text: string) => void;
const draftLines = (d: any, line: Line) => {
  line(`MAIN QUESTION: ${quoted(d.question)}`);
  line(`Title: ${named(d.title, 200)}`);
  line(`Choice: ${d.pick}. Opens for answers ${d.opensForAnswers}. Minimum bond ${d.minBondXdai} xDAI.`);
  if (d.group) line(`Part ${d.group.part} of ${d.group.of} of the group ${named(d.group.title, 200)}`);
  for (const i of d.items) {
    line(`#${i.index} ${named(i.name, 200)} (token ${i.token}), from ${i.lowest} to ${i.highest}, opens for answers ${i.opensForAnswers}`);
    line(`   Question: ${quoted(i.question)}`);
  }
};
const COMMANDS: Record<string, Command> = {
  validate: { title: "SESSION DRAFT", run: validate, human: (o, line) => { draftLines(o.draft, line); line(`Takes ${o.transactionsToCreate} transaction(s) to create.`); if (o.metadataFile) line(`Display document written to ${o.metadataFile}`); } },
  "split-draft": { title: "GROUP OF SESSIONS", run: splitDraft, human: (o, line) => { for (const p of o.parts) line(`Part ${p.part}: ${p.question ?? "(needs its own question)"} Items: ${p.items.join(", ")}`); for (const f of o.files ?? []) line(`Wrote ${f}`); } },
  create: { title: "CREATE A SESSION, REVIEW ONLY", run: create, human: (o, line) => { draftLines(o.draft, line); line(`Display document ${o.metadataUri}`); if (o.afterwards) line(o.afterwards); } },
  "add-items": { title: "ADD THE ITEMS, REVIEW ONLY", run: addItems, human: (o, line) => { line(`SESSION ${o.session.id}: ${quoted(o.session.question)} (${o.session.items} of ${o.session.of} items on chain)`); draftLines(o.draft, line); } },
  "add-liquidity": {
    title: "ADD LIQUIDITY, REVIEW ONLY",
    run: addLiquidity,
    human: (o, line) => {
      line(`SESSION ${o.session.id}, question by its creator: ${quoted(o.session.question)}`);
      if (o.funding) line(`Money added: ${o.funding.amount}. From the trade wallet: ${o.funding.fromTradeWallet}. From the own wallet: ${o.funding.fromOwnWallet}.`);
      line(`Positions are held by the trade wallet ${o.tradeWallet.address}`);
      for (const i of o.items ?? []) {
        line(`#${i.index} ${named(i.item)}: ${i.note ?? `starts at ${i.startsAt} (from ${i.priceFrom}; UP costs ${i.upPrice}, DOWN ${i.downPrice})`}`);
        if (!i.note) { line(`   UP pool ${i.upPool}; DOWN pool ${i.downPool}`); line(`   Left in the trade wallet: ${i.leftInTradeWallet}`); }
      }
    },
  },
  "remove-liquidity": { title: "REMOVE LIQUIDITY, REVIEW ONLY", run: removeLiquidity, human: (o, line) => { line(`SESSION ${o.session.id}, question by its creator: ${quoted(o.session.question)}`); for (const r of o.removed) line(`- #${r.index} ${named(r.item)}, position ${r.position}: ${r.returns}`); if (o.afterwards) line(o.afterwards); } },
};

export const main = (argv: readonly string[]) => runCli("foresight-create", USAGE, FLAGS, COMMANDS, argv);
if (invokedDirectly(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
