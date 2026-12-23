// Records the tapes of foresight-rpc.test.js: plays one made-up session from
// creation to payout on a LOCAL copy of Gnosis, through the skill's own
// commands, and keeps what the node answered at each stage.
//
// Not part of `npm test`. Needed again when a helper change alters the calldata
// it builds or the reads it makes. Needs Foundry's anvil (play money only):
//
//   anvil --fork-url https://gnosis-rpc.publicnode.com --port 18545 --chain-id 100 --auto-impersonate --silent
//   node test/helpers/foresight-record.mjs http://127.0.0.1:18545
//
// Start from a fresh anvil: the script moves its clock forward by a year.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { fixturesDir, readKey, runMain, simKey, unpack, viem } = require("./foresight-tape.js");
const { DRAFT, IPFS, CREATOR, TRADER, METADATA_URI } = require("../fixtures/kleros-foresight/story.js");
const { encodeFunctionData, numberToHex, pad, parseAbi, parseEther } = viem;

const upstream = process.argv[2];
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(upstream ?? "")) throw new Error("usage: foresight-record.mjs http://127.0.0.1:<anvil port>   (a local node only)");
const post = async (method, params = []) => {
  const response = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return response.json();
};
const rpc = async (method, params) => {
  const answer = await post(method, params);
  if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
  return answer.result;
};
if (!/anvil/i.test(await rpc("web3_clientVersion"))) throw new Error("this is not anvil");

// -- recording proxy -----------------------------------------------------------
let tape;
const codes = {};
// Keep only the logs the helpers read: in simulations, pool Swap events (what a trade got);
// in receipts, the trade wallet and session factory events and sDAI transfers.
const SWAP = viem.keccak256(viem.toHex("Swap(address,address,int256,int256,uint160,uint128,int24)"));
const TRANSFER = viem.keccak256(viem.toHex("Transfer(address,address,uint256)"));
const FACTORIES = ["0x28e3afbdf711755c4400e3d7f74df5d3cc9c369c", "0xa5cc8a7372a771d24b1bd55a160e20d94cba0140"]; // trade wallets, sessions
const SDAI = "0xaf204776c7245bf4147c2612bf6e5972ee483701";
const simLogRead = (log) => log.topics[0]?.toLowerCase() === SWAP;
const receiptLogRead = (log) => FACTORIES.includes(log.address.toLowerCase()) || (log.address.toLowerCase() === SDAI && log.topics[0]?.toLowerCase() === TRANSFER);
const trim = (blocks) => blocks.map(({ calls }) => ({ calls: calls.map(({ status, gasUsed, returnData, logs, error }) => ({ status, gasUsed, returnData, logs: (logs ?? []).filter(simLogRead).map(({ address, topics, data }) => ({ address, topics, data })), ...(error ? { error } : {}) })) }));
const proxy = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", async () => {
    const { id, method, params = [] } = JSON.parse(body);
    const answer = await post(method, params);
    if (!answer.error) {
      if (method === "eth_getCode") codes[params[0].toLowerCase()] = answer.result;
      else if (method === "eth_simulateV1") tape.simulations[simKey(params)] = answer.result = trim(answer.result);
      else if (method === "eth_call") {
        const { reads, open } = unpack(params[0]);
        (open ? open(answer.result) : [answer.result]).forEach((result, index) => { tape.reads[readKey(reads[index].to, reads[index].data)] = result; });
      } else if (method !== "eth_chainId") {
        if (method === "eth_getBlockByNumber") answer.result = { ...answer.result, transactions: [] };
        if (method === "eth_getTransactionReceipt" && answer.result) answer.result = { ...answer.result, logs: answer.result.logs.filter(receiptLogRead) };
        tape.other[`${method} ${JSON.stringify(params).toLowerCase()}`] = answer.result;
      }
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ...answer, id }));
  });
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${proxy.address().port}`;
const start = () => { tape = { reads: {}, simulations: {}, other: {} }; };
const save = (name) => {
  fs.writeFileSync(path.join(fixturesDir, `${name}.json`), `${JSON.stringify(tape, null, 1)}\n`);
  console.log(`wrote ${name}.json: ${Object.keys(tape.reads).length} reads, ${Object.keys(tape.simulations).length} simulations`);
};

// -- commands ------------------------------------------------------------------
const draftFile = path.join(fs.mkdtempSync("/tmp/foresight-record-"), "draft.json");
fs.writeFileSync(draftFile, JSON.stringify(DRAFT));
async function command(file, args, code = 0) {
  const result = await runMain(file, [...args.map((arg) => (arg === "DRAFT" ? draftFile : arg)), "--rpc-url", url], { ipfs: IPFS });
  if (result.code !== code) throw new Error(`${args.join(" ")} exited ${result.code}, not ${code}: ${result.out}`);
  return result.json;
}
async function approved(file, args) {
  const review = await command(file, args);
  return command(file, [...args, "--approved", review.approvalCode]);
}
async function send({ transactions }) {
  const hashes = [];
  for (const tx of transactions) {
    const hash = await rpc("eth_sendTransaction", [{ from: tx.from, to: tx.to, value: tx.value, data: tx.data, gas: numberToHex(BigInt(tx.gasLimit)) }]);
    let receipt = null;
    while (receipt === null) receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt.status !== "0x1") throw new Error(`${tx.what} reverted`);
    hashes.push(hash);
  }
  return hashes;
}
async function answer(question, value) {
  const data = encodeFunctionData({ abi: parseAbi(["function submitAnswer(bytes32,bytes32,uint256) payable"]), functionName: "submitAnswer", args: [question, pad(numberToHex(value)), 0n] });
  await send({ transactions: [{ from: CREATOR, to: "0xE78996A233895bE74a66F451f1019cA9734205cc", value: numberToHex(parseEther("1")), data, gasLimit: 500_000n, what: "answer" }] });
}
const until = async (time) => { await rpc("evm_setNextBlockTimestamp", [time]); await rpc("evm_mine"); };

for (const who of [CREATOR, TRADER]) await rpc("anvil_setBalance", [who, numberToHex(parseEther("1000"))]);

// -- the story -----------------------------------------------------------------
start();
const creation = await approved("foresight-create", ["create", "--draft", "DRAFT", "--metadata-uri", METADATA_URI, "--address", CREATOR]);
save("1-before");
const [created] = await send(creation);

start();
const { events } = await command("foresight", ["receipt", "--tx", created]);
const id = String(events.find(({ event }) => event === "ParentMarketDeployed").sessionId);
const liquidity = await approved("foresight-create", ["add-liquidity", "--session", id, "--amount", "100", "--pay", "xdai", "--start", "Alice Ng=2000", "--start", "Bob Ruiz=3000", "--start", "Carol Diaz=2500", "--address", CREATOR]);
await command("foresight-create", ["create", "--draft", "DRAFT", "--metadata-uri", METADATA_URI, "--address", CREATOR], 2);
tape.created = created;
tape.session = id;
save("2-created");
await send(liquidity);

start();
await command("foresight", ["session", "--session", id]);
const wanted = ["predict", "--session", id, "--estimate", "Alice Ng=2600", "--estimate", "Bob Ruiz=2400", "--amount", "20", "--pay", "xdai"];
await command("foresight", wanted);
const prediction = await approved("foresight", [...wanted, "--address", TRADER]);
await command("foresight", ["positions", "--session", id, "--address", TRADER]);
await command("foresight", ["deposit", "--token", "xdai", "--amount", "5", "--address", TRADER]);
tape.session = id;
save("3-open");
const sent = await send(prediction);

start();
await command("foresight", ["receipt", "--tx", sent.at(-1)]);
await command("foresight", ["positions", "--session", id, "--address", TRADER]);
await command("foresight", [...wanted.slice(0, 7), "--address", TRADER], 2);
await command("foresight", ["merge", "--session", id, "--address", TRADER]);
await command("foresight-create", ["remove-liquidity", "--session", id, "--address", CREATOR]);
tape.session = id;
tape.predicted = sent.at(-1);
save("4-held");

const { decision, items } = await command("foresight", ["session", "--session", id]);
await until(Math.floor(Date.parse(DRAFT.items[0].opensForAnswers) / 1000) + 60);
await answer(decision.answer.questionId, 0n); // Alice Ng
await answer(items[0].answer.questionId, parseEther("3000"));
await until(Number((await rpc("eth_getBlockByNumber", ["latest", false])).timestamp) + 302_400 + 60);
start();
await command("foresight", ["redeem", "--session", id, "--address", TRADER], 2);
await command("foresight", [...wanted, "--address", TRADER], 2);
await command("foresight-create", ["add-liquidity", "--session", id, "--amount", "5", "--address", CREATOR], 2);
const record = await approved("foresight", ["resolve", "--session", id, "--address", TRADER]);
tape.session = id;
save("5-answered");
await send(record);

start();
await command("foresight", ["session", "--session", id]);
await approved("foresight", ["redeem", "--session", id, "--address", TRADER, "--to-owner"]);
await command("foresight", ["redeem", "--session", id, "--address", TRADER, "--holder", "wallet"], 2);
tape.session = id;
save("6-resolved");

fs.writeFileSync(path.join(fixturesDir, "code.json"), `${JSON.stringify(codes, null, 1)}\n`);
proxy.close();
