// Runs the kleros-foresight helpers in-process, and plays back what a Gnosis
// node and the IPFS gateway answered when a tape was recorded.
//
// A tape holds one block. Contract reads are kept one by one (the helper packs
// them into Multicall3 batches whose order changes between runs), simulations by
// the hash of their exact parameters: a helper that builds other calldata than
// the recorded run finds no answer and the test fails.
// Recorded by foresight-record.mjs on a local copy of Gnosis. The sessions are
// public; the accounts are made up and held play money only.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { RpcError } = require("./rpc-stub.js");

const scriptsDir = path.join(__dirname, "..", "..", "kleros-foresight", "scripts");
const fixturesDir = path.join(__dirname, "..", "fixtures", "kleros-foresight");
const tsxApi = path.join(scriptsDir, "node_modules", "tsx", "dist", "esm", "api", "index.cjs");
const haveDeps = fs.existsSync(tsxApi);
const viem = haveDeps ? require(path.join(scriptsDir, "node_modules", "viem")) : {};

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const multicallAbi = haveDeps ? viem.parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]) : [];
const simKey = (params) => crypto.createHash("sha256").update(JSON.stringify(params)).digest("hex");
const readKey = (to, data) => `${to} ${data}`.toLowerCase();

/// The reads inside an eth_call, and how to put their answers back together.
function unpack(call) {
  if (call.to?.toLowerCase() !== MULTICALL3) return { reads: [{ to: call.to, data: call.data }], pack: ([answer]) => answer };
  const { args } = viem.decodeFunctionData({ abi: multicallAbi, data: call.data });
  return {
    reads: args[0].map(({ target, callData }) => ({ to: target, data: callData })),
    pack: (answers) => viem.encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: answers.map((answer) => (answer === null ? { success: false, returnData: "0x" } : { success: true, returnData: answer })) }),
    open: (result) => viem.decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: result }).map(({ success, returnData }) => (success ? returnData : null)),
  };
}

/// sDAI's rate for amounts no recorded run asked about (1 sDAI = 1.272 xDAI, close to the tapes' own).
function sDaiRate(to, data) {
  if (to.toLowerCase() !== "0xaf204776c7245bf4147c2612bf6e5972ee483701") return undefined;
  const amount = () => BigInt(`0x${data.slice(10)}`);
  const value = data.startsWith("0x07a2d13a") ? (amount() * 1_272n) / 1_000n : data.startsWith("0xef8b30f7") ? (amount() * 1_000n) / 1_272n : undefined;
  return value === undefined ? undefined : viem.numberToHex(value, { size: 32 });
}

const loadTape = (name) => JSON.parse(fs.readFileSync(path.join(fixturesDir, `${name}.json`), "utf8"));
let codes;
const codeOf = (address) => (codes ??= loadTape("code"))[address.toLowerCase()] ?? "0x";

/// An RPC scenario for rpc-stub.js. `change` overrides answers: `method(name, params, recorded)`
/// for whole requests, `read(to, data, recorded)` for single contract reads; undefined keeps the tape's.
function player(tape, change = {}) {
  const missing = [];
  const recorded = (method, params) => {
    if (method === "eth_chainId") return "0x64";
    if (method === "eth_getCode") return codeOf(params[0]);
    if (method === "eth_simulateV1") return tape.simulations[simKey(params)];
    if (method === "eth_call") {
      const { reads, pack } = unpack(params[0]);
      const answers = reads.map(({ to, data }) => {
        const kept = tape.reads[readKey(to, data)] ?? sDaiRate(to, data);
        const answer = change.read?.(to.toLowerCase(), data, kept);
        const final = answer === undefined ? kept : answer;
        if (final === undefined) missing.push(readKey(to, data));
        return final ?? null;
      });
      if (answers.length === 1 && answers[0] === null && params[0].to.toLowerCase() !== MULTICALL3) throw new RpcError(3, "execution reverted", "0x");
      return pack(answers);
    }
    return tape.other[`${method} ${JSON.stringify(params).toLowerCase()}`];
  };
  return {
    missing,
    handle(method, params) {
      const changed = change.method?.(method, params, () => recorded(method, params));
      const answer = changed === undefined ? recorded(method, params) : changed;
      if (answer === undefined) {
        missing.push(`${method} ${JSON.stringify(params).slice(0, 200)}`);
        throw new RpcError(-32000, `not on the tape: ${method}`);
      }
      return answer;
    },
  };
}

/// A simulation in which everything succeeds and nothing is logged, for sequences no tape holds.
const everythingSucceeds = (params, gas = 1_000_000) => params[0].blockStateCalls.map(({ calls }) => ({ calls: calls.map(() => ({ status: "0x1", gasUsed: viem.numberToHex(gas), returnData: `0x${"0".repeat(64)}`, logs: [] })) }));

// `main` prints to the console and fetches from IPFS, both global: one run at a time.
const modules = new Map();
let queue = Promise.resolve();
async function load(file) {
  if (!modules.has(file)) modules.set(file, require(tsxApi).tsImport(path.join(scriptsDir, `${file}.ts`), __filename));
  return modules.get(file);
}
/// `nodes` maps a public RPC's URL to the stub that plays it; any other address is refused.
function runMain(file, args, { ipfs = {}, fetchIpfs, nodes = {} } = {}) {
  const once = async () => {
    const { main } = await load(file);
    let stdout = "";
    let stderr = "";
    const { log, error } = console;
    const realFetch = globalThis.fetch;
    console.log = (...parts) => { stdout += `${parts.join(" ")}\n`; };
    console.error = (...parts) => { stderr += `${parts.join(" ")}\n`; };
    globalThis.fetch = async (url, options) => {
      const target = String(typeof url === "object" && "url" in url ? url.url : url);
      if (!target.startsWith("https://cdn.kleros.link/ipfs/")) {
        const played = Object.entries(nodes).find(([node]) => target.replace(/\/$/, "") === node)?.[1];
        if (played) return realFetch(new Request(played, typeof url === "object" && "url" in url ? url : options));
        if (Object.keys(nodes).length > 0 && target.startsWith("https://")) throw new TypeError("fetch failed");
        if (!target.startsWith("http://127.0.0.1:")) throw new Error(`a test tried to reach ${target}`);
        return realFetch(url, options);
      }
      if (fetchIpfs) return fetchIpfs(target, options, realFetch);
      const file = ipfs[target.slice("https://cdn.kleros.link".length)];
      return file === undefined ? new Response("", { status: 404 }) : new Response(options?.method === "HEAD" ? null : file, { status: 200 });
    };
    try {
      const code = await main(args);
      let json;
      try { json = JSON.parse(stdout); } catch { json = undefined; }
      return { code, stdout, stderr, out: `${stdout}\n${stderr}`, json };
    } finally {
      console.log = log;
      console.error = error;
      globalThis.fetch = realFetch;
    }
  };
  const result = queue.then(once);
  queue = result.catch(() => {});
  return result;
}

module.exports = { scriptsDir, fixturesDir, haveDeps, viem, simKey, readKey, unpack, loadTape, codeOf, player, everythingSucceeds, runMain };
