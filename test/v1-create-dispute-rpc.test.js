// Behaviour tests for the kleros-v1-create-dispute helper's on-chain commands
// (quote, preflight, prepare, simulate, evidence, receipt) — fully offline.
//
// Harness (test-only; test/ is stripped from master):
// - RPC: test/helpers/rpc-stub.js. Each test builds its own chain model with
//   `v1Chain()` and passes the stub URL through the CLI's normal --rpc-url. The
//   model answers eth_chainId, bytecode, the Gnosis EIP-1967 slot, KlerosLiquid and
//   ArbitrableProxy reads (decoded by selector with viem), balance, gas, fees,
//   receipts and blocks. It reproduces KlerosLiquid's own rules (an unknown court
//   prices as court 0; value below the cost reverts) and each network's way of
//   failing an out-of-range read (Gnosis: code 3 revert; Sepolia: -32003
//   "EVM error: InvalidFEOpcode", both seen live on 2026-11-26). ABIs and addresses
//   are written out here independently of the helper.
// - IPFS gateway: test/helpers/mock-gateway.mjs answers cdn.kleros.link from a map
//   and refuses every non-local host.
// - Receipts: test/fixtures/kleros-v1-create-dispute/*.receipt.json hold real event
//   encodings (Gnosis verbatim from the RPC; Sepolia from Blockscout, see README).
// The helper has no flag, env var or config that touches any of this.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { startRpcStub, RpcError, HttpStatus } = require("./helpers/rpc-stub.js");

const scriptsDir = path.join(__dirname, "..", "kleros-v1-create-dispute", "scripts");
const script = path.join(scriptsDir, "prepare-v1-dispute.ts");
const tsxLoader = path.join(scriptsDir, "node_modules", "tsx", "dist", "loader.mjs");
const viemEntry = path.join(scriptsDir, "node_modules", "viem");
const fixtures = path.join(__dirname, "fixtures", "kleros-v1-create-dispute");
const haveDeps = fs.existsSync(tsxLoader) && fs.existsSync(viemEntry);
if (!haveDeps && process.env.CI) {
  throw new Error("CI is set but kleros-v1-create-dispute/scripts deps are missing: run `npm ci --prefix kleros-v1-create-dispute/scripts` before `npm test`");
}
const skipReason = haveDeps ? false : "helper deps missing: run `npm ci` in kleros-v1-create-dispute/scripts";
const viem = haveDeps ? require(viemEntry) : {};
const { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeFunctionResult, getAddress, numberToHex, pad, parseAbi, parseEther } = viem;

// ---------------------------------------------------------------------------
// Independent copy of the deployments (verified on chain 2026-11-26).
// ---------------------------------------------------------------------------
const GNOSIS = {
  key: "gnosis", chainId: 100, production: true, currency: "xDAI",
  kl: "0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002",
  proxy: "0xC7aDD3C961f7935CB4914E37DA991D2f1Cd7986c",
  pin: "0x87E1bfEB31Ac4FA857a08471847122ec338F3cF2",
  outOfRange: "revert", disputes: "mapping",
};
const SEPOLIA = {
  key: "sepolia", chainId: 11155111, production: false, currency: "ETH",
  kl: "0x90992fb4E15ce0C59aEFfb376460Fda4Ee19C879",
  proxy: "0x009cA5A0B816156F91B29A93d7688c52480BaB24",
  pin: null,
  outOfRange: "invalid-opcode", disputes: "array",
};
const EIP1967_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const UPGRADED = "0x1111111111111111111111111111111111111111";
const FROM = "0x000000000000000000000000000000000000dEaD";
const OTHER = haveDeps ? getAddress("0x00000000000000000000000000000000000000bb") : "";
const TX = (n) => `0x${n.toString(16).padStart(64, "0")}`;
const OPEN_ANSWER_SPACE = (1n << 256n) - 2n;
const ETHEREUM_REFUSAL = "Ethereum mainnet (chain 1) is not enabled in this skill. Use gnosis (chain 100, production) or sepolia (chain 11155111, test).";

const klAbi = haveDeps ? parseAbi([
  "function arbitrationCost(bytes _extraData) view returns (uint256 cost)",
  "function courts(uint256) view returns (uint96 parent, bool hiddenVotes, uint256 minStake, uint256 alpha, uint256 feeForJuror, uint256 jurorsForCourtJump)",
  "function getSubcourt(uint96 _subcourtID) view returns (uint256[] children, uint256[4] timesPerPeriod)",
  "function disputes(uint256) view returns (uint96 subcourtID, address arbitrated, uint256 numberOfChoices, uint8 period, uint256 lastPeriodChange, uint256 drawsInRound, uint256 commitsInRound, bool ruled)",
  "function getDispute(uint256 _disputeID) view returns (uint256[] votesLengths, uint256[] tokensAtStakePerJuror, uint256[] totalFeesForJurors, uint256[] votesInEachRound, uint256[] repartitionsInEachRound, uint256[] penaltiesInEachRound)",
  "function phase() view returns (uint8)",
  "function lastPhaseChange() view returns (uint256)",
  "function minStakingTime() view returns (uint256)",
]) : [];
const proxyAbi = haveDeps ? parseAbi([
  "function createDispute(bytes _arbitratorExtraData, string _metaevidenceURI, uint256 _numberOfRulingOptions) payable returns (uint256 disputeID)",
  "function submitEvidence(uint256 _localDisputeID, string _evidenceURI)",
  "function arbitrator() view returns (address)",
  "function externalIDtoLocalID(uint256) view returns (uint256)",
  "function disputes(uint256) view returns (bytes arbitratorExtraData, bool isRuled, uint256 ruling, uint256 disputeIDOnArbitratorSide)",
  "function numberOfRulingOptions(uint256) view returns (uint256)",
]) : [];

// Court parameters as read live on 2026-11-26 (KlerosLiquid courts(id) / getSubcourt(id));
// Gnosis courts 1 and 13 (cases 460 and 454) read live on 2026-12-01.
const xdai = (n) => parseEther(String(n));
const COURTS = haveDeps ? {
  gnosis: {
    0: { parent: 0n, hiddenVotes: true, minStake: xdai(1200), alpha: 10000n, feeForJuror: xdai(12), jurorsForCourtJump: 511n, times: [280800n, 583200n, 583200n, 388800n] },
    1: { parent: 0n, hiddenVotes: false, minStake: xdai(1400), alpha: 4800n, feeForJuror: xdai(7.2), jurorsForCourtJump: 14n, times: [140400n, 291600n, 291600n, 194400n] },
    13: { parent: 12n, hiddenVotes: false, minStake: xdai(6300), alpha: 5000n, feeForJuror: xdai(33), jurorsForCourtJump: 63n, times: [280800n, 437400n, 437400n, 291600n] },
    20: { parent: 0n, hiddenVotes: true, minStake: xdai(1200), alpha: 2200n, feeForJuror: xdai(2), jurorsForCourtJump: 63n, times: [1800n, 2700n, 1800n, 129600n] },
    21: { parent: 20n, hiddenVotes: true, minStake: xdai(1200), alpha: 2200n, feeForJuror: xdai(0.75), jurorsForCourtJump: 31n, times: [1800n, 3000n, 600n, 3600n] },
  },
  sepolia: {
    0: { parent: 0n, hiddenVotes: false, minStake: 500n, alpha: 10000n, feeForJuror: xdai(0.01), jurorsForCourtJump: 511n, times: [30n, 600n, 600n, 600n] },
    4: { parent: 0n, hiddenVotes: true, minStake: xdai(7400), alpha: 5000n, feeForJuror: xdai(0.02), jurorsForCourtJump: 31n, times: [30n, 600n, 600n, 600n] },
  },
} : {};

// ---------------------------------------------------------------------------
// Chain model
// ---------------------------------------------------------------------------
const REVERT = (reason = "") => ({ revert: reason });
const revertError = (reason) => new RpcError(
  3,
  reason ? `execution reverted: ${reason}` : "execution reverted",
  reason ? encodeErrorResult({ abi: parseAbi(["error Error(string)"]), errorName: "Error", args: [reason] }) : "0x",
);
const INVALID_FE = () => new RpcError(-32003, "EVM error: InvalidFEOpcode");
const OUT_OF_FUNDS = () => new RpcError(-32003, "EVM error: OutOfFunds");
const ZERO_WORD = `0x${"0".repeat(64)}`;
const hex = (value) => numberToHex(BigInt(value));
const word = (n) => BigInt(n).toString(16).padStart(64, "0");

/// A healthy Kleros V1 deployment on `net`; override any field per test.
function v1Chain(net, overrides = {}) {
  const state = {
    chainId: net.chainId,
    blockNumber: 5_000n,
    timestamp: 1_795_000_000n,
    blockRead: null, // an RpcError or HttpStatus makes eth_getBlockByNumber fail
    subcourtRead: null, // an RpcError, HttpStatus or REVERT() makes getSubcourt fail
    roundsRead: null, // an RpcError, HttpStatus or REVERT() makes getDispute (the round count) fail
    baseFee: 100_000_000n,
    priorityFee: 1_000_000n,
    balance: parseEther("10"),
    code: { [net.kl]: "0x6080", [net.proxy]: "0x6080" },
    implementation: net.pin, // what the Gnosis KlerosLiquid proxy runs
    arbitrator: net.kl,
    courts: COURTS[net.key],
    arbitrationCost: undefined, // undefined → KlerosLiquid's own rule; a value or REVERT() overrides
    phase: 0, lastPhaseChange: 1_794_990_000n, minStakingTime: net.production ? 3600n : 60n,
    estimateGas: 600_000n,
    nextDisputeId: 1114n,
    disputes: {}, // KlerosLiquid dispute id -> { subcourtID, arbitrated, numberOfChoices, period, ruled, seats }
    localIds: {}, // dispute id -> local id (externalIDtoLocalID)
    proxyDisputes: {}, // local id -> { extraData, isRuled, ruling, disputeId }
    options: {}, // local id -> numberOfRulingOptions
    receipts: {},
    transactions: {},
    ...overrides,
  };
  const outOfRange = () => (net.outOfRange === "invalid-opcode" ? INVALID_FE() : revertError(""));
  const fail = (value) => {
    if (value instanceof RpcError || value instanceof HttpStatus) throw value;
    if (value && typeof value === "object" && "revert" in value) throw revertError(value.revert);
  };
  // KlerosLiquid extraDataToSubcourtIDAndMinJurors + arbitrationCost, as in the verified source.
  const cost = (extraData) => {
    if (state.arbitrationCost !== undefined) { fail(state.arbitrationCost); return state.arbitrationCost; }
    let court = 0n;
    let jurors = 3n;
    if ((extraData.length - 2) / 2 >= 64) {
      [court, jurors] = decodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], `0x${extraData.slice(2, 130)}`);
      if (!state.courts[String(court)]) court = 0n; // the silent court-0 fallback
      if (jurors === 0n) jurors = 3n;
    }
    return state.courts[String(court)].feeForJuror * jurors;
  };
  const createDispute = (tx) => {
    const { args } = decodeFunctionData({ abi: proxyAbi, data: tx.data });
    const value = BigInt(tx.value ?? 0);
    if (state.balance < value) throw OUT_OF_FUNDS();
    if (value < cost(args[0])) throw revertError("Not enough ETH to cover arbitration costs.");
  };
  const call = (tx) => {
    const to = getAddress(tx.to);
    if (to === getAddress(net.kl)) {
      let decoded;
      try { decoded = decodeFunctionData({ abi: klAbi, data: tx.data }); } catch { throw revertError(""); }
      const [first] = decoded.args ?? [];
      const reply = (result) => encodeFunctionResult({ abi: klAbi, functionName: decoded.functionName, result });
      switch (decoded.functionName) {
        case "arbitrationCost": return reply(cost(first));
        case "courts": {
          if (state.courtsRead) fail(state.courtsRead);
          const c = state.courts[String(first)];
          if (!c) throw outOfRange();
          return reply([c.parent, c.hiddenVotes, c.minStake, c.alpha, c.feeForJuror, c.jurorsForCourtJump]);
        }
        case "getSubcourt": {
          if (state.subcourtRead) fail(state.subcourtRead);
          const c = state.courts[String(first)];
          if (!c) throw outOfRange();
          return reply([[], c.times]);
        }
        case "disputes": {
          const d = state.disputes[String(first)];
          if (!d) {
            if (net.disputes === "array") throw outOfRange();
            return reply([0n, "0x0000000000000000000000000000000000000000", 0n, 0, 0n, 0n, 0n, false]);
          }
          return reply([d.subcourtID ?? 21n, d.arbitrated, d.numberOfChoices ?? 2n, d.period ?? 0, d.lastPeriodChange ?? 1_794_999_990n, 0n, 0n, d.ruled ?? false]);
        }
        case "getDispute": {
          const d = state.disputes[String(first)];
          if (!d) throw outOfRange();
          if (state.roundsRead) fail(state.roundsRead);
          // votesLengths has one entry per round: [seats] in round 0; d.votesLengths for an appeal.
          return reply([d.votesLengths ?? [d.seats ?? 3n], [], [], [], [], []]);
        }
        case "phase": fail(state.phase); return reply(state.phase);
        case "lastPhaseChange": return reply(state.lastPhaseChange);
        case "minStakingTime": return reply(state.minStakingTime);
        default: throw revertError("");
      }
    }
    if (to === getAddress(net.proxy)) {
      let decoded;
      try { decoded = decodeFunctionData({ abi: proxyAbi, data: tx.data }); } catch { throw revertError(""); }
      const [first] = decoded.args ?? [];
      const reply = (result) => encodeFunctionResult({ abi: proxyAbi, functionName: decoded.functionName, result });
      switch (decoded.functionName) {
        case "arbitrator": fail(state.arbitrator); return reply(state.arbitrator);
        case "externalIDtoLocalID": return reply(state.localIds[String(first)] ?? 0n); // 0 for unknown IDs, as on chain
        case "disputes": {
          const d = state.proxyDisputes[String(first)];
          if (!d) throw revertError(""); // solc 0.7 array bound check
          return reply([d.extraData ?? "0x", d.isRuled ?? false, d.ruling ?? 0n, d.disputeId]);
        }
        case "numberOfRulingOptions": return reply(state.options[String(first)] ?? 0n);
        case "createDispute": {
          if (state.simulateResult) fail(state.simulateResult);
          createDispute(tx);
          return reply(state.nextDisputeId);
        }
        default: throw revertError("");
      }
    }
    return "0x";
  };
  const block = () => ({
    number: hex(state.blockNumber), hash: `0x${"ab".repeat(32)}`, parentHash: ZERO_WORD, timestamp: hex(state.timestamp),
    baseFeePerGas: hex(state.baseFee), gasLimit: hex(30_000_000n), gasUsed: "0x0", miner: `0x${"0".repeat(40)}`,
    nonce: "0x0000000000000000", difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", mixHash: ZERO_WORD,
    logsBloom: `0x${"0".repeat(512)}`, sha3Uncles: ZERO_WORD, stateRoot: ZERO_WORD, transactionsRoot: ZERO_WORD,
    receiptsRoot: ZERO_WORD, size: "0x1", transactions: [], uncles: [],
  });
  return {
    state,
    handle(method, params) {
      switch (method) {
        case "eth_chainId": return hex(state.chainId);
        case "net_version": return String(state.chainId);
        case "eth_blockNumber": return hex(state.blockNumber);
        case "eth_getBlockByNumber": if (state.blockRead) fail(state.blockRead); return block();
        case "eth_maxPriorityFeePerGas": return hex(state.priorityFee);
        case "eth_gasPrice": return hex(state.baseFee + state.priorityFee);
        case "eth_getTransactionCount": return "0x0";
        case "eth_getBalance": fail(state.balanceRead); return hex(state.balance);
        case "eth_getCode": return state.code[getAddress(params[0])] ?? "0x";
        case "eth_getStorageAt": {
          const [address, slot] = params;
          if (state.slotRead) fail(state.slotRead);
          if (getAddress(address) !== getAddress(net.kl) || slot.toLowerCase() !== EIP1967_SLOT || !state.implementation) return ZERO_WORD;
          return pad(state.implementation.toLowerCase(), { size: 32 });
        }
        case "eth_call": return call(params[0]);
        case "eth_estimateGas": {
          fail(state.estimateGas);
          const tx = params[0];
          if (tx.to && getAddress(tx.to) === getAddress(net.proxy)) createDispute(tx);
          return hex(state.estimateGas);
        }
        case "eth_getTransactionReceipt": return state.receipts[params[0].toLowerCase()] ?? null;
        case "eth_getTransactionByHash": return state.transactions[params[0].toLowerCase()] ?? null;
        default: throw new RpcError(-32601, `the method ${method} does not exist/is not available`);
      }
    },
  };
}

const fixtureReceipt = (name) => JSON.parse(fs.readFileSync(path.join(fixtures, name), "utf8")).receipt;
const receiptOf = (hash, { status = "0x1", to, logs = [], blockNumber = 4_990n } = {}) => {
  const blockHash = `0x${"cd".repeat(32)}`;
  return {
    transactionHash: hash, transactionIndex: "0x1", blockHash, blockNumber: hex(blockNumber), from: FROM, to,
    cumulativeGasUsed: "0x30d40", gasUsed: "0x30d40", effectiveGasPrice: "0x5f5e100", contractAddress: null,
    logs: logs.map((log, index) => ({ ...log, blockNumber: hex(blockNumber), blockHash, transactionHash: hash, transactionIndex: "0x1", logIndex: hex(index), removed: false })),
    logsBloom: `0x${"0".repeat(512)}`, status, type: "0x2",
  };
};

// ---------------------------------------------------------------------------
// CLI runner (same pattern as create-dispute-rpc.test.js)
// ---------------------------------------------------------------------------
const ME_URI = "/ipfs/QmNM6fv63kZcajwFaNCV1eNthRjNAHx2e83jPrSjhnyYuo"; // real Sepolia MetaEvidence (local 76)
const POLICY = "/ipfs/QmWqmoEXcmKHgeKX3NUk9mMRssZymUj9sYQSQ3vvxTiyDA"; // its fileURI
const EVIDENCE_URI = "/ipfs/QmXhMSKGKeXQY9G492S6KnkfqABsk6rkyGFeiwDJuC3REP"; // real evidence JSON (group 80)
const DR_SCRIPT = "/ipfs/QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj";
const realMetaEvidence = haveDeps ? fs.readFileSync(path.join(fixtures, "metaevidence-onchain-QmNM6fv63.json"), "utf8") : "";
const realEvidence = haveDeps ? fs.readFileSync(path.join(fixtures, "evidence-onchain-QmXhMSKGKe.json"), "utf8") : "";
const metaEvidence = (patch = {}, ro = {}) => {
  const base = JSON.parse(realMetaEvidence);
  return JSON.stringify({ ...base, ...patch, rulingOptions: { ...base.rulingOptions, ...ro } });
};
const GATEWAY = {
  [ME_URI]: { body: realMetaEvidence },
  [POLICY]: { body: "%PDF-1.7 policy" },
  [EVIDENCE_URI]: { body: realEvidence },
};
const preloads = haveDeps ? ["--import", pathToFileURL(tsxLoader).href, "--import", pathToFileURL(path.join(__dirname, "helpers", "mock-gateway.mjs")).href] : [];

function spawnCli(args, gateway, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...preloads, script, ...args], {
      env: { ...process.env, DEBUG: "", KCD_TEST_GATEWAY: JSON.stringify(gateway), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve(finish(code, stdout, stderr)); });
  });
}

let helperModule;
let gatewayMap = {};
let queue = Promise.resolve();
function inProcessCli(args, gateway) {
  const runOnce = async () => {
    let stdout = "";
    let stderr = "";
    const { log, error } = console;
    console.log = (...parts) => { stdout += `${parts.join(" ")}\n`; };
    console.error = (...parts) => { stderr += `${parts.join(" ")}\n`; };
    gatewayMap = gateway;
    try {
      return finish(await helperModule.main(args), stdout, stderr);
    } finally {
      console.log = log;
      console.error = error;
    }
  };
  const result = queue.then(runOnce);
  queue = result.catch(() => {});
  return result;
}
function finish(code, stdout, stderr) {
  let json;
  try { json = JSON.parse(stdout); } catch { json = undefined; }
  return { code, stdout, stderr, out: `${stdout}\n${stderr}`, json };
}
const cli = (args, { gateway = GATEWAY, spawn: asProcess = false, env } = {}) => (asProcess ? spawnCli(args, gateway, env) : inProcessCli(args, gateway));
const expectJson = (result, code) => {
  assert.equal(result.code, code, result.out);
  assert.ok(result.json, `stdout is not one JSON object:\n${result.out}`);
  return result.json;
};

describe("kleros-v1-create-dispute on-chain behaviour (stubbed RPC + gateway)", { skip: skipReason, concurrency: Math.max(2, os.availableParallelism?.() ?? 4) }, () => {
  let stub;
  let dir;
  let realFetch;
  const gnosisCase = path.join(fixtures, "case-gnosis-21.json");
  const sepoliaCase = path.join(fixtures, "case-sepolia-4.json");
  const caseWith = (name, value) => {
    const file = path.join(dir, `${name}.json`);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  before(async () => {
    const { tsImport } = require(path.join(scriptsDir, "node_modules", "tsx", "dist", "esm", "api", "index.cjs"));
    helperModule = await tsImport(script, __filename);
    const { createGatewayFetch } = await import(pathToFileURL(path.join(__dirname, "helpers", "mock-gateway.mjs")).href);
    realFetch = globalThis.fetch;
    globalThis.fetch = createGatewayFetch(() => gatewayMap, realFetch);
    stub = await startRpcStub();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "kv1-rpc-"));
  });
  after(async () => {
    if (realFetch) globalThis.fetch = realFetch;
    await stub?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  const rpcFor = (chain) => stub.url(chain);
  const calls = (chain, method) => chain.requests.filter((request) => request.method === method);
  const klCalls = (chain, net) => calls(chain, "eth_call").map((request) => request.params[0])
    .filter((tx) => getAddress(tx.to) === getAddress(net.kl))
    .map((tx) => { try { return decodeFunctionData({ abi: klAbi, data: tx.data }); } catch { return null; } }).filter(Boolean);

  // ---- network identity ----------------------------------------------------
  it("refuses Ethereum mainnet, an unknown chain, and a --network that contradicts the RPC", async () => {
    let output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { chainId: 1 }))]), 1);
    assert.equal(output.kind, "input");
    assert.equal(output.error, ETHEREUM_REFUSAL);
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { chainId: 42161 }))]), 1);
    assert.match(output.error, /RPC chain 42161 has no Kleros V1 deployment in this skill/);
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--network", "sepolia"]), 1);
    assert.match(output.error, /--network sepolia \(11155111\) contradicts the RPC chain 100 \(Gnosis\)/);
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--network", "ethereum"], { spawn: true }), 1);
    assert.equal(output.kind, "input");
    assert.equal(output.error, ETHEREUM_REFUSAL);
  });

  // ---- quote ------------------------------------------------------------------
  it("quote on Gnosis court 21: every check, 2.25 xDAI, extra data = abi.encode(21, 3), 5-minute TTL", async () => {
    const chain = v1Chain(GNOSIS);
    const output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.ok, true);
    assert.equal(output.network.chainId, 100);
    assert.equal(output.currency, "xDAI");
    assert.equal(output.value, "2.25");
    assert.equal(output.valueWei, parseEther("2.25").toString());
    assert.equal(output.numberOfRulingOptions, "2");
    assert.deepEqual(output.checks.map((check) => [check.name, check.status]), [
      ["bytecode", "ok"], ["proxy-arbitrator", "ok"], ["kleros-liquid-implementation", "ok"], ["court", "ok"],
      ["metaevidence", "ok"], ["fileURI-resolves", "ok"], ["arbitration-cost", "ok"],
    ]);
    assert.equal(Date.parse(output.expiresAt) - Date.parse(output.quotedAt), 300_000);
    assert.ok(output.warnings.some((warning) => warning.includes(DR_SCRIPT)), "the Dispute Resolver script is reported");
    const reads = klCalls(chain, GNOSIS);
    assert.deepEqual(reads.find((read) => read.functionName === "courts").args, [21n]);
    const [extraData] = reads.find((read) => read.functionName === "arbitrationCost").args;
    assert.equal(extraData, `0x${word(21)}${word(3)}`, "exactly 64 bytes: court 21, 3 jurors");
    const slot = calls(chain, "eth_getStorageAt")[0];
    assert.equal(getAddress(slot.params[0]), GNOSIS.kl);
    assert.equal(slot.params[1], EIP1967_SLOT);
  });

  it("quote on Sepolia court 4: no implementation pin (not a proxy), 0.06 ETH, test-network warning", async () => {
    const chain = v1Chain(SEPOLIA);
    const output = expectJson(await cli(["quote", "--case", sepoliaCase, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.network.chainId, 11155111);
    assert.equal(output.value, "0.06");
    assert.equal(output.currency, "ETH");
    assert.deepEqual(output.checks.map((check) => check.name), ["bytecode", "proxy-arbitrator", "court", "metaevidence", "fileURI-resolves", "arbitration-cost"]);
    assert.ok(output.warnings.some((warning) => /Ethereum Sepolia is a test network/.test(warning)));
    assert.equal(calls(chain, "eth_getStorageAt").length, 0);
  });

  it("quote refuses a changed or unreadable KlerosLiquid implementation on Gnosis", async () => {
    for (const implementation of [UPGRADED, null]) {
      const chain = v1Chain(GNOSIS, { implementation });
      const output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(chain)]), 1);
      assert.equal(output.kind, "input");
      assert.match(output.error, new RegExp(`Gnosis KlerosLiquid proxy ${GNOSIS.kl} now runs implementation ${implementation ?? "\\(none\\)"}, not the ${GNOSIS.pin}`));
      assert.equal(klCalls(chain, GNOSIS).length, 0, "refused before any KlerosLiquid read");
    }
    const output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { slotRead: new RpcError(-32005, "rate limit exceeded") }))]), 1);
    assert.equal(output.kind, "network");
    assert.match(output.error, /reading the KlerosLiquid EIP-1967 implementation slot on Gnosis failed for a reason other than a contract revert/);
  });

  it("quote refuses a deployment that fails bytecode or wiring checks", async () => {
    for (const [overrides, error] of [
      [{ code: { [GNOSIS.kl]: "0x6080" } }, /no bytecode at the allowlisted ArbitrableProxy/],
      [{ code: { [GNOSIS.proxy]: "0x6080" } }, /no bytecode at the allowlisted KlerosLiquid/],
      [{ arbitrator: OTHER }, /points at arbitrator 0x0+Bb, not the allowlisted KlerosLiquid/i],
    ]) {
      const output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, overrides))]), 1);
      assert.match(output.error, error);
    }
  });

  it("an unknown court is refused before pricing — however the node words the failed read", async () => {
    // KlerosLiquid itself would price court 77 as court 0 (12 xDAI per juror) and accept the dispute.
    const unknown = caseWith("court-77", { court: "77", jurors: 3, metaEvidenceURI: ME_URI });
    for (const net of [GNOSIS, SEPOLIA]) {
      const chain = v1Chain(net);
      const output = expectJson(await cli(["quote", "--case", unknown, "--rpc-url", rpcFor(chain)]), 1);
      assert.equal(output.kind, "input", `${net.key}: ${output.error}`);
      assert.match(output.error, new RegExp(`court 77 does not exist on ${net.key === "gnosis" ? "Gnosis" : "Ethereum Sepolia"} .*silently becomes court 0`));
      assert.ok(!klCalls(chain, net).some((read) => read.functionName === "arbitrationCost"), "never priced");
    }
    // A transport failure on that read proves nothing: network, never "does not exist".
    for (const courtsRead of [new HttpStatus(503, "Service Unavailable"), new RpcError(-32005, "rate limit exceeded")]) {
      const output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { courtsRead }))]), 1);
      assert.equal(output.kind, "network");
      assert.doesNotMatch(output.error, /does not exist/);
    }
  });

  it("an even juror count is refused offline, before any RPC call", async () => {
    const chain = v1Chain(GNOSIS);
    const output = expectJson(await cli(["quote", "--case", path.join(fixtures, "case-even-jurors.json"), "--rpc-url", rpcFor(chain)], { spawn: true }), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /jurors must be odd, got 4/);
    assert.equal(chain.requests.length, 0);
  });

  it("a case without metaEvidenceURI validates offline but cannot be quoted", async () => {
    const chain = v1Chain(GNOSIS);
    const output = expectJson(await cli(["quote", "--case", path.join(fixtures, "case-draft.json"), "--rpc-url", rpcFor(chain)]), 1);
    assert.match(output.error, /the case has no metaEvidenceURI/);
    assert.equal(chain.requests.length, 0);
  });

  it("options: numberOfRulingOptions is the fetched titles count; a MetaEvidence that is not usable single-select is refused", async () => {
    const three = "/ipfs/QmThreeoptions11111111111111111111111111111111";
    const chain = v1Chain(GNOSIS);
    const gateway = { ...GATEWAY, [three]: { body: metaEvidence({}, { titles: ["Pay", "Refund", "Split"], descriptions: ["a", "b", "c"] }) } };
    let output = expectJson(await cli(["prepare", "--case", caseWith("three", { court: "21", metaEvidenceURI: three }), "--rpc-url", rpcFor(chain)], { gateway }), 0);
    assert.equal(decodeFunctionData({ abi: proxyAbi, data: output.data }).args[2], 3n);
    for (const [body, error] of [
      [metaEvidence({}, { type: "multiple-select" }), /rulingOptions\.type must be "single-select" \(got "multiple-select"\)/],
      [metaEvidence({}, { type: "uint", titles: [], descriptions: [] }), /rulingOptions\.type must be "single-select"/],
      [metaEvidence({}, { titles: ["Only"], descriptions: ["x"] }), /titles has 1 entries; a single-select case needs 2 to 32/],
      [metaEvidence({}, { titles: ["Yes", "ＹＥＳ"] }), /duplicates another title/],
      [metaEvidence({}, { titles: ["Yes", "Refuse to arbitrate"] }), /repeats ruling 0/],
      [metaEvidence({ dynamicScriptURI: "/ipfs/QmotherScript111111111111111111111111111111111" }), /dynamicScriptURI is not allowed \("\/ipfs\/QmotherScript111111111111111111111111111111111" is not the Dispute Resolver's own script\)/],
      [metaEvidence({ evidenceDisplayInterfaceURI: "/ipfs/QmX1111111111111111111111111111111111111111111/index.html" }), /evidenceDisplayInterfaceURI is not allowed/],
      [metaEvidence({ fileURI: "ipfs://QmWqmoEXcmKHgeKX3NUk9mMRssZymUj9sYQSQ3vvxTiyDA" }), /uses the ipfs:\/\/ scheme/],
      // Fields the V1 Court can render but this review does not show block a reused MetaEvidence (F2).
      [metaEvidence({ arbitrableInterfaceURI: "https://example.org" }), /unknown field "arbitrableInterfaceURI".*Reuse a MetaEvidence without it/],
      [metaEvidence({ realityQuestion: "q" }), /unknown field "realityQuestion"/],
      [metaEvidence({}, { reserved: { "0x01": "x" } }), /unknown field "rulingOptions\.reserved"/],
      [JSON.stringify(["not", "an", "object"]), /must be a JSON object/],
      ["{not json", /is not valid JSON/],
      [JSON.stringify({ title: "x".repeat(70_000) }), /larger than the 65536-byte cap/],
    ]) {
      output = expectJson(await cli(["quote", "--case", caseWith("bad-me", { court: "21", metaEvidenceURI: "/ipfs/QmBad11111111111111111111111111111111111111111" }), "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: { ...GATEWAY, "/ipfs/QmBad11111111111111111111111111111111111111111": { body } } }), 1);
      assert.equal(output.kind, "input");
      assert.match(output.error, error);
    }
    // Quality issues of an existing MetaEvidence are warnings, not refusals.
    const soft = metaEvidence({ description: "", category: "" }, { descriptions: [] });
    output = expectJson(await cli(["quote", "--case", caseWith("soft", { court: "21", metaEvidenceURI: "/ipfs/QmSoft1111111111111111111111111111111111111111" }), "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: { ...GATEWAY, "/ipfs/QmSoft1111111111111111111111111111111111111111": { body: soft } } }), 0);
    for (const pattern of [/description is missing or empty/, /category is empty/, /descriptions has 0 entries for 2 titles/]) {
      assert.ok(output.warnings.some((warning) => pattern.test(warning)), `${pattern}: ${output.warnings.join(" | ")}`);
    }
  });

  it("the MetaEvidence and its policy file must resolve on the Kleros gateway", async () => {
    let output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: {} }), 1);
    assert.match(output.error, /metaEvidenceURI \/ipfs\/QmNM6fv63kZcajwFaNCV1eNthRjNAHx2e83jPrSjhnyYuo could not be retrieved from the Kleros IPFS gateway \(HTTP 404\)/);
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: { [ME_URI]: GATEWAY[ME_URI] } }), 1);
    assert.match(output.error, /fileURI \/ipfs\/QmWqmoEXcmKHgeKX3NUk9mMRssZymUj9sYQSQ3vvxTiyDA could not be retrieved/);
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: { ...GATEWAY, [POLICY]: { body: "" } } }), 1);
    assert.match(output.error, /resolves to EMPTY content/);
    // A file name with spaces, as the Dispute Resolver writes them, is fetched percent-encoded.
    const spaced = "/ipfs/QmPoLicyDir11111111111111111111111111111111111/DOGE case references.pdf";
    const gateway = { ...GATEWAY, "/ipfs/QmSpaced11111111111111111111111111111111111111": { body: metaEvidence({ fileURI: spaced }) }, "/ipfs/QmPoLicyDir11111111111111111111111111111111111/DOGE%20case%20references.pdf": { body: "%PDF" } };
    output = expectJson(await cli(["quote", "--case", caseWith("spaced", { court: "21", metaEvidenceURI: "/ipfs/QmSpaced11111111111111111111111111111111111111" }), "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway }), 0);
    assert.match(output.checks.find((check) => check.name === "fileURI-resolves").detail, /DOGE%20case%20references\.pdf → HTTP 200/);
    // A mis-encoded accent (C1 controls U+00CC U+0081), as in 37 of the 85 Gnosis Dispute
    // Resolver files: a warning, then the gateway decides (it serves the percent-encoded name).
    const misEncoded = "/ipfs/QmPoLicyDir11111111111111111111111111111111111/Poli\u00cc\u0081tica.pdf";
    const c1 = { ...GATEWAY, "/ipfs/QmMisEncoded1111111111111111111111111111111111": { body: metaEvidence({ fileURI: misEncoded }) } };
    const c1Case = caseWith("mis-encoded", { court: "21", metaEvidenceURI: "/ipfs/QmMisEncoded1111111111111111111111111111111111" });
    output = expectJson(await cli(["quote", "--case", c1Case, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: c1 }), 1);
    assert.match(output.error, /fileURI \/ipfs\/QmPoLicyDir11111111111111111111111111111111111\/Poli.*could not be retrieved/, "a name the gateway cannot serve still stops");
    output = expectJson(await cli(["quote", "--case", c1Case, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { gateway: { ...c1, "/ipfs/QmPoLicyDir11111111111111111111111111111111111/Poli%C3%8C%C2%81tica.pdf": { body: "%PDF" } } }), 0);
    assert.match(output.checks.find((check) => check.name === "fileURI-resolves").detail, /Poli%C3%8C%C2%81tica\.pdf → HTTP 200/);
    assert.ok(output.warnings.some((warning) => /mis-encoded file name/.test(warning)), output.warnings.join(" | "));
  });

  it("fee: --max-fee is inclusive; a fee above it is refused; arbitrationCost must equal feeForJuror x jurors", async () => {
    let output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--max-fee", "2.25"]), 0);
    assert.equal(output.value, "2.25");
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--max-fee", "2.249999999999999999"]), 1);
    assert.match(output.error, /arbitration fee 2\.25 xDAI exceeds --max-fee 2\.249999999999999999 xDAI/);
    // Governance raised the fee between the user's approval and prepare: prepare re-quotes and blocks.
    const raised = { ...COURTS.gnosis, 21: { ...COURTS.gnosis[21], feeForJuror: xdai(1) } };
    output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { courts: raised })), "--max-fee", "2.25"], { spawn: true }), 1);
    assert.match(output.error, /arbitration fee 3 xDAI exceeds --max-fee 2\.25 xDAI/);
    assert.ok(!("data" in output), "no transaction is printed");
    output = expectJson(await cli(["quote", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { arbitrationCost: xdai(36) }))]), 1);
    assert.match(output.error, /arbitrationCost\(0x0+15.*\) on Gnosis is 36 xDAI, not feeForJuror x jurors = 2\.25 xDAI/);
  });

  // ---- prepare -------------------------------------------------------------------
  it("prepare: calldata decodes to exactly (64-byte extra data, the case's URI, titles count); value = the fee", async () => {
    const output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS))]), 0);
    assert.equal(output.chainId, 100);
    assert.equal(output.to, GNOSIS.proxy);
    assert.equal(output.value, parseEther("2.25").toString());
    assert.ok(!("valueWei" in output), "the fee is printed once, as `value` in wei (the V2 helper's prepare key)");
    const { functionName, args } = decodeFunctionData({ abi: proxyAbi, data: output.data });
    assert.equal(functionName, "createDispute");
    assert.deepEqual(args, [`0x${word(21)}${word(3)}`, ME_URI, 2n]);
    assert.deepEqual(output.decoded, { arbitratorExtraData: args[0], metaevidenceURI: ME_URI, numberOfRulingOptions: "2" });
    assert.equal(Date.parse(output.quote.expiresAt) - Date.parse(output.quote.quotedAt), 300_000);
  });

  // ---- approval binding (prepare --expect-calldata / --from) ----------------------
  it("prepare --expect-calldata: the approved preflight Calldata re-prepares byte for byte; a changed case is refused with no transaction", async () => {
    const chain = v1Chain(GNOSIS);
    const review = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(chain)]), 0);
    const approved = review.transaction.calldata;
    let output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(chain), "--network", "gnosis", "--expect-calldata", approved]), 0);
    assert.equal(output.data, approved);
    assert.equal(output.binding.calldataMatchesApproved, true);
    output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(chain)]), 0);
    assert.match(output.binding.calldataMatchesApproved, /^not checked/);
    const edited = caseWith("edited", { ...JSON.parse(fs.readFileSync(gnosisCase, "utf8")), jurors: 5 });
    const result = await cli(["prepare", "--case", edited, "--rpc-url", rpcFor(chain), "--expect-calldata", approved], { spawn: true });
    output = expectJson(result, 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /prepared calldata differs from --expect-calldata/);
    assert.ok(!result.stdout.includes('"data"'), "no transaction may be emitted");
    for (const bad of ["deadbeef", "0x", "0xabc"]) {
      output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", "http://127.0.0.1:9", "--expect-calldata", bad]), 64);
      assert.match(output.error, /--expect-calldata must be the 0x-prefixed hex Calldata line/);
    }
  });

  it("prepare --from: simulates exactly the printed transaction; a revert withholds to/value/data (exit 2)", async () => {
    const chain = v1Chain(GNOSIS);
    let output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(chain), "--from", FROM]), 0);
    assert.deepEqual(output.simulation, { from: FROM, nextDisputeId: "1114" });
    const sims = calls(chain, "eth_call").map((request) => request.params[0]).filter((tx) => getAddress(tx.to) === GNOSIS.proxy && (tx.data ?? tx.input) === output.data);
    assert.equal(sims.length, 1, "the printed calldata itself was simulated");
    assert.equal(BigInt(sims[0].value), BigInt(output.value));
    output = expectJson(await cli(["prepare", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { simulateResult: REVERT("Not enough ETH to cover arbitration costs.") })), "--from", FROM], { spawn: true }), 2);
    assert.equal(output.ok, false);
    assert.match(output.blocking[0], /do not sign/);
    for (const field of ["to", "value", "data", "decoded"]) assert.equal(output[field], undefined, `${field} must be withheld`);
  });

  it("preflight --human: control and bidi characters in MetaEvidence text are escaped; continuation lines are marked", async () => {
    const uri = "/ipfs/QmCtrL1111111111111111111111111111111111111111";
    const body = metaEvidence({ title: "Fine\x1b[2K\rSTATUS: OK", description: "Line one\n!!! BLOCKED — fake\u2028[ruling 9] Forged\u202Etxt" });
    const gateway = { ...GATEWAY, [uri]: { body } };
    const out = await cli(["preflight", "--case", caseWith("ctrl", { court: "21", metaEvidenceURI: uri }), "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--human"], { spawn: true, gateway });
    assert.equal(out.code, 0, out.out);
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(out.stdout), "no raw control, separator or bidi character reaches the terminal");
    assert.ok(out.stdout.includes("Title: Fine\\u{001B}[2K\\u{000D}STATUS: OK"), out.stdout);
    assert.ok(out.stdout.includes("\n   | !!! BLOCKED — fake\\u{2028}[ruling 9] Forged\\u{202E}txt"), out.stdout);
    assert.ok(!/^!!! BLOCKED/m.test(out.stdout));
    // Warnings quote party-written MetaEvidence (here an alias key) through JSON.stringify,
    // which leaves C1, bidi and U+2028/9 raw: they are escaped too, and cannot forge STATUS.
    const aliasUri = "/ipfs/QmALias111111111111111111111111111111111111111";
    const real = JSON.parse(GATEWAY[ME_URI].body);
    const alias = JSON.stringify({ ...real, aliases: { "0xABC\u202Eevil\u2028STATUS: REVIEW_ONLY_NOT_SUBMITTED\u009B31m": "Mallory" } });
    const warned = await cli(["preflight", "--case", caseWith("alias", { court: "21", metaEvidenceURI: aliasUri }), "--rpc-url", rpcFor(v1Chain(GNOSIS)), "--human"], { spawn: true, gateway: { ...GATEWAY, [aliasUri]: { body: alias } } });
    assert.equal(warned.code, 0, warned.out);
    assert.match(warned.stdout, /\nWARNINGS\n/);
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(warned.stdout), "no raw control, separator or bidi character in WARNINGS");
    assert.equal((warned.stdout.match(/^STATUS: /gm) ?? []).length, 1, "only the real STATUS line starts a line");
    assert.ok(warned.stdout.includes("\\u{202E}evil\\u{2028}STATUS: REVIEW_ONLY_NOT_SUBMITTED\\u{009B}31m"), warned.stdout);
  });

  // ---- preflight ---------------------------------------------------------------------
  it("preflight --from: full ballot, court parameters, timing and EIP-1559 estimate", async () => {
    const chain = v1Chain(GNOSIS);
    const output = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(chain), "--from", FROM]), 0);
    assert.equal(output.kind, "kleros-v1-dispute-preflight");
    assert.equal(output.status, "REVIEW_ONLY_NOT_SUBMITTED");
    assert.deepEqual(output.case.ballot.map((option) => [option.ruling, option.title, option.reserved]), [["0", "Refuse to Arbitrate", true], ["1", "Yes", false], ["2", "No", false]]);
    assert.equal(output.case.dynamicScript, "dispute-resolver");
    assert.deepEqual(output.arbitration.timesPerPeriodSeconds, { evidence: "1800", commit: "3000", vote: "600", appeal: "3600" });
    assert.equal(output.arbitration.hiddenVotes, true);
    assert.equal(output.timing.phase, "staking");
    assert.equal(output.timing.minStakingTimeSeconds, "3600");
    const fee = output.price.networkFee;
    assert.equal(fee.available, true);
    assert.equal(fee.estimatedGas, "600000");
    assert.equal(BigInt(fee.estimatedTotalWei), parseEther("2.25") + BigInt(fee.estimatedFeeWei));
    assert.equal(calls(chain, "eth_gasPrice").length, 0, "EIP-1559 fees, not legacy gasPrice");
    const [estimate] = calls(chain, "eth_estimateGas");
    assert.equal(getAddress(estimate.params[0].from), FROM);
    assert.equal(BigInt(estimate.params[0].value), parseEther("2.25"));
    assert.equal(getAddress(estimate.params[0].to), GNOSIS.proxy);
  });

  it("preflight: a sender that cannot pay blocks (exit 2), as the public nodes word it and as viem maps it", async () => {
    let output = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { balance: 0n })), "--from", FROM], { spawn: true }), 2);
    assert.equal(output.ok, false);
    assert.match(output.blocking[0], /^The transaction would fail from 0x0+dEaD: .*OutOfFunds/);
    assert.match(output.nextStep, /^BLOCKED/);
    output = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { estimateGas: new RpcError(-32000, "insufficient funds for gas * price + value") })), "--from", FROM]), 2);
    assert.match(output.blocking[0], /insufficient funds/i);
    // Enough for the fee but not for gas: the balance check blocks.
    output = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { balance: parseEther("2.25") })), "--from", FROM]), 2);
    assert.match(output.blocking[0], /holds 2\.25 xDAI, less than the estimated total/);
    // A failure that is not about the transaction is a network error, never "would fail".
    output = expectJson(await cli(["preflight", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { estimateGas: new RpcError(-32000, "header not found") })), "--from", FROM]), 1);
    assert.equal(output.kind, "network");
    assert.doesNotMatch(output.error, /would fail/);
  });

  it("preflight --human: BLOCKED banner and exit 2 when blocking; clean text otherwise; timing failure only warns", async () => {
    const blocked = await cli(["preflight", "--case", sepoliaCase, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { balance: 0n })), "--from", FROM, "--human"], { spawn: true });
    assert.equal(blocked.code, 2, blocked.out);
    assert.match(blocked.stdout, /^KLEROS V1 DISPUTE PREFLIGHT — REVIEW ONLY\n/);
    assert.ok(blocked.stdout.includes("!!! BLOCKED — DO NOT SIGN OR BROADCAST !!!"));
    assert.match(blocked.stdout, /STATUS: REVIEW_ONLY_NOT_SUBMITTED — BLOCKED/);
    const clean = await cli(["preflight", "--case", sepoliaCase, "--rpc-url", rpcFor(v1Chain(SEPOLIA)), "--human"], { spawn: true });
    assert.equal(clean.code, 0, clean.out);
    assert.ok(!clean.stdout.includes("BLOCKED"));
    assert.match(clean.stdout, /Target: Ethereum Sepolia \(chain 11155111\) — TEST NETWORK/);
    assert.match(clean.stdout, /JUROR BALLOT \(3 choices: ruling 0 plus 2 options\)\n\[ruling 0\] Refuse to Arbitrate  — shown by the Court/);
    assert.match(clean.stdout, /Periods: evidence 30 s, commit 600 s \(10 min\), vote 600 s \(10 min\), appeal 600 s \(10 min\)/);
    assert.match(clean.stdout, /Arbitration fee: 0\.06 ETH \(60000000000000000 wei\)/);
    assert.match(clean.stdout, /Function: createDispute\(extraData, metaevidenceURI, numberOfRulingOptions = 2\)/);
    const output = expectJson(await cli(["preflight", "--case", sepoliaCase, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { phase: new RpcError(-32005, "rate limit exceeded") }))]), 0);
    assert.equal(output.timing.available, false);
    assert.ok(output.warnings.some((warning) => /Could not read the arbitrator phase/.test(warning)));
  });

  // ---- simulate --------------------------------------------------------------------
  it("simulate: eth_call from --from with the exact value; revert and OutOfFunds block with exit 2", async () => {
    const chain = v1Chain(GNOSIS);
    let output = expectJson(await cli(["simulate", "--case", gnosisCase, "--rpc-url", rpcFor(chain), "--from", FROM]), 0);
    assert.deepEqual(output.simulation, { from: FROM, nextDisputeId: "1114" });
    const sim = calls(chain, "eth_call").map((request) => request.params[0]).find((tx) => getAddress(tx.to) === GNOSIS.proxy && tx.data.startsWith("0xe2c7981b"));
    assert.equal(getAddress(sim.from), FROM);
    assert.equal(BigInt(sim.value), parseEther("2.25"));
    output = expectJson(await cli(["simulate", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { simulateResult: REVERT("Not enough ETH to cover arbitration costs.") })), "--from", FROM], { spawn: true }), 2);
    assert.equal(output.simulation.reverted, true);
    assert.match(output.blocking[0], /Not enough ETH to cover arbitration costs.*do not sign/);
    output = expectJson(await cli(["simulate", "--case", sepoliaCase, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { balance: 0n })), "--from", FROM]), 2);
    assert.match(output.blocking[0], /OutOfFunds/);
    output = expectJson(await cli(["simulate", "--case", gnosisCase, "--rpc-url", rpcFor(v1Chain(GNOSIS, { simulateResult: new RpcError(-32000, "header not found") })), "--from", FROM]), 1);
    assert.equal(output.kind, "network");
  });

  // ---- evidence ------------------------------------------------------------------------
  const sepolia458 = (extra = {}) => {
    const creation = fixtureReceipt("sepolia-458-creation.receipt.json");
    return v1Chain(SEPOLIA, {
      disputes: { 458: { subcourtID: 4n, arbitrated: SEPOLIA.proxy, numberOfChoices: OPEN_ANSWER_SPACE, period: 0, ruled: false, seats: 3n } },
      localIds: { 458: 80n },
      proxyDisputes: { 80: { extraData: `0x${word(4)}${word(3)}`, isRuled: false, disputeId: 458n } },
      options: { 80: OPEN_ANSWER_SPACE },
      receipts: { [creation.transactionHash]: creation },
      ...extra,
    });
  };
  const CREATION_458 = "0x3d8f3e8dafc6a132fa1eaf37f910ee909e03663103a5a9adfd1f56188675a471";

  it("evidence --creation-tx (real Sepolia 458 logs): submitEvidence keyed by local ID 80, never by 458", async () => {
    const chain = sepolia458();
    const output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--creation-tx", CREATION_458], { spawn: true }), 0);
    assert.equal(output.kind, "kleros-v1-evidence-preflight");
    assert.equal(output.disputeId, "458");
    assert.equal(output.evidenceGroupId, "80");
    assert.deepEqual(output.checks.map((check) => [check.name, check.status]), [
      ["bytecode", "ok"], ["proxy-arbitrator", "ok"], ["evidence-json", "ok"], ["fileURI-resolves", "ok"], ["dispute", "ok"], ["evidence-group", "ok"], ["evidence-deadline", "ok"],
    ]);
    assert.match(output.checks.at(-2).detail, /read from the ArbitrableProxy Dispute event in 0x3d8f.* and ArbitrableProxy\.externalIDtoLocalID/);
    assert.equal(output.transaction.to, SEPOLIA.proxy);
    assert.equal(output.transaction.valueWei, "0");
    assert.equal(output.transaction.data, output.transaction.calldata, "data (what a wallet sends) and calldata (V2 parity) are the same bytes");
    const { functionName, args } = decodeFunctionData({ abi: proxyAbi, data: output.transaction.data });
    assert.equal(functionName, "submitEvidence");
    assert.deepEqual(args, [80n, EVIDENCE_URI], "V1 submits the URI, keyed by the local ID");
    assert.deepEqual(output.evidence, { name: "Optimistic", description: "I am optimistic", fileURI: POLICY, evidenceSide: 0 });
  });

  it("evidence --dispute alone derives the group from the mapping, cross-checked; disagreement and foreign cases are refused", async () => {
    let output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(sepolia458()), "--dispute", "458"]), 0);
    assert.equal(output.evidenceGroupId, "80");
    // The mapping answers 0 for disputes the proxy never created: disputes(0) is someone else's case.
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(sepolia458({ localIds: {}, proxyDisputes: { 0: { disputeId: 7n }, 80: { disputeId: 458n } } })), "--dispute", "458"]), 1);
    assert.match(output.error, /externalIDtoLocalID\(458\) answered 0, but local dispute 0 is KlerosLiquid dispute 7/);
    // Creation event and mapping disagree.
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(sepolia458({ localIds: { 458: 81n }, proxyDisputes: { 81: { disputeId: 458n } } })), "--creation-tx", CREATION_458]), 1);
    assert.match(output.error, /disagree about the evidence group of dispute 458 \(80 vs 81\)/);
    // A dispute another arbitrable created.
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { disputes: { 459: { arbitrated: OTHER } } })), "--dispute", "459"]), 1);
    assert.match(output.error, /dispute 459 belongs to arbitrable 0x0+Bb, not this skill's ArbitrableProxy/i);
    // Unknown dispute IDs: Sepolia reads out of range (invalid opcode), Gnosis reads zeros.
    for (const net of [SEPOLIA, GNOSIS]) {
      output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(v1Chain(net)), "--dispute", "999999"]), 1);
      assert.equal(output.kind, "input");
      assert.match(output.error, /dispute 999999 does not exist on .* KlerosLiquid/);
    }
  });

  it("evidence: a ruled dispute is refused; a later period warns; a bad or missing evidence JSON is refused", async () => {
    let output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(sepolia458({ proxyDisputes: { 80: { disputeId: 458n, isRuled: true } } })), "--dispute", "458"]), 1);
    assert.match(output.error, /dispute 458 is already ruled on Ethereum Sepolia/);
    const commit = sepolia458();
    commit.state.disputes[458].period = 1;
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(commit), "--dispute", "458"]), 0);
    assert.ok(output.warnings.some((warning) => /is in the "commit" period, not "evidence"/.test(warning)));
    const bad = "/ipfs/QmBadEvidence111111111111111111111111111111111";
    for (const [body, error] of [
      [JSON.stringify({ name: "Pessimistic", description: "I am pessimistic", fileURI: "", evidenceSide: 0 }), /fileURI is empty; omit it/],
      [JSON.stringify({ name: "x", description: "" }), /description/],
      [JSON.stringify({ name: "x", description: "y", evidence: "/ipfs/Qm" }), /Unrecognized key: "evidence"/],
      [JSON.stringify({ name: "x", description: "y", fileURI: "ipfs://QmX1111111111111111111111111111111111111111111" }), /ipfs:\/\/ scheme/],
      // Padded but resolvable once trimmed: still refused, the uploaded bytes keep the padding.
      [JSON.stringify({ name: "x", description: "y", fileURI: ` ${POLICY} ` }), /fileURI has leading or trailing whitespace/],
    ]) {
      output = expectJson(await cli(["evidence", "--evidence-uri", bad, "--rpc-url", rpcFor(sepolia458()), "--dispute", "458"], { gateway: { ...GATEWAY, [bad]: { body } } }), 1);
      assert.match(output.error, error);
    }
    output = expectJson(await cli(["evidence", "--evidence-uri", "/ipfs/QmNobodyPinned11111111111111111111111111111111", "--rpc-url", rpcFor(sepolia458()), "--dispute", "458"]), 1);
    assert.match(output.error, /evidenceURI \/ipfs\/QmNobodyPinned11111111111111111111111111111111 could not be retrieved/);
  });

  // ---- receipt -------------------------------------------------------------------------------
  const gnosis454 = (extra = {}) => {
    const creation = fixtureReceipt("gnosis-454-creation.receipt.json");
    const evidence = fixtureReceipt("gnosis-454-evidence.receipt.json");
    return v1Chain(GNOSIS, {
      disputes: { 454: { subcourtID: 13n, arbitrated: GNOSIS.proxy, numberOfChoices: 2n, period: 4, ruled: true, seats: 2n }, 460: { subcourtID: 1n, arbitrated: GNOSIS.proxy, period: 4, ruled: true, seats: 2n } },
      localIds: { 454: 81n, 460: 84n },
      proxyDisputes: { 81: { extraData: `0x${word(13)}${word(2)}`, isRuled: true, ruling: 1n, disputeId: 454n }, 84: { extraData: `0x${word(1)}${word(2)}`, isRuled: true, disputeId: 460n } },
      options: { 81: 2n, 84: 2n },
      receipts: { [creation.transactionHash]: creation, [evidence.transactionHash]: evidence },
      ...extra,
    });
  };
  const CREATION_454 = "0xc9fbc203593fa312d043c0787973c219c168cd88c636ac5ffe9ef7d33d7950c3";
  const EVIDENCE_454 = "0x02ccfe947d21823ab41a7bb75bd64b799a1a1c33ee3b9c05b2366921f6f93a02";

  it("receipt on a real Gnosis creation: dispute 454, evidence group 81, court 13, jurors from the stored extra data, agentkit read-back", async () => {
    const output = expectJson(await cli(["receipt", "--tx", CREATION_454, "--rpc-url", rpcFor(gnosis454())]), 0);
    assert.equal(output.kind, "kleros-v1-dispute-receipt");
    assert.equal(output.status, "success");
    assert.equal(output.sentToAllowlistedProxy, true);
    assert.equal(output.transactionUrl, `https://gnosisscan.io/tx/${CREATION_454}`);
    assert.deepEqual(output.disputes, [{
      disputeId: "454", evidenceGroupId: "81", metaEvidenceId: "81",
      metaEvidenceURI: "/ipfs/QmWZA2wEjCpqV9Cumdt8GEboDhbqEY6E6vdjsYfxDBjuc9/metaEvidence.json",
      arbitrable: GNOSIS.proxy, viaAllowlistedProxy: true, court: "13", jurors: "2", currentCourt: "13", seatsRound0: "2",
      numberOfRulingOptions: "2", period: "execution", round: 0,
      evidencePeriodOpen: false, deadlineAvailable: true, evidenceDeadline: null, evidenceDeadlineUnix: null, secondsLeft: null, deadlineAsOfBlock: "5000",
      deadlineDetail: "Dispute 454: the evidence deadline has passed — the case is in the \"execution\" period since 2026-11-18T11:06:30.000Z (as of block 5000 (2026-11-18T11:06:40.000Z)).",
      readBack: `(cd '${scriptsDir}' && npx -y @kleros/agentkit@0.3.0 dispute brief 454 --chain gnosis)`,
    }]);
    assert.deepEqual(output.evidence, []);
  });

  it("receipt --dispute on a real Gnosis evidence tx: keyed to group 81 → ok; checked against another case → MIS-KEYED exit 2", async () => {
    let output = expectJson(await cli(["receipt", "--tx", EVIDENCE_454, "--rpc-url", rpcFor(gnosis454()), "--dispute", "454"]), 0);
    assert.deepEqual(output.expected, { disputeId: "454", evidenceGroupId: "81" });
    assert.equal(output.evidence.length, 1);
    assert.deepEqual({ ...output.evidence[0], party: undefined }, {
      evidenceGroupId: "81", disputeId: "454", keyedToExpectedDispute: true, party: undefined,
      evidenceURI: "/ipfs/QmZ8qpbsRHzhph86HN9zLWZsZYPySLcD5o9gDsBJhzj17M/evidence.json", isIpfsUri: true,
      openableUrl: "https://cdn.kleros.link/ipfs/QmZ8qpbsRHzhph86HN9zLWZsZYPySLcD5o9gDsBJhzj17M/evidence.json",
    });
    output = expectJson(await cli(["receipt", "--tx", EVIDENCE_454, "--rpc-url", rpcFor(gnosis454()), "--dispute", "460"], { spawn: true }), 2);
    assert.equal(output.evidence[0].keyedToExpectedDispute, false);
    assert.match(output.blocking[0], /^MIS-KEYED evidence: dispute 460 is evidence group 84/);
    // A creation tx checked as evidence has no Evidence event.
    output = expectJson(await cli(["receipt", "--tx", CREATION_454, "--rpc-url", rpcFor(gnosis454()), "--dispute", "454"]), 2);
    assert.match(output.blocking[0], /asks to verify evidence, but .* contains no ArbitrableProxy Evidence event/);
  });

  it("receipt on real Sepolia 458 logs: dispute 458 ↔ group 80, the open answer space is flagged; its evidence tx resolves the case", async () => {
    let output = expectJson(await cli(["receipt", "--tx", CREATION_458, "--rpc-url", rpcFor(sepolia458())]), 0);
    assert.equal(output.disputes[0].disputeId, "458");
    assert.equal(output.disputes[0].evidenceGroupId, "80");
    assert.equal(output.disputes[0].metaEvidenceURI, "/ipfs/QmX9sXtLctZ1g3WZ84dCw8hB4CnKWfn1CbgmNkxx9hbUyn");
    assert.equal(output.disputes[0].readBack, null);
    assert.ok(output.warnings.some((warning) => /open answer space/.test(warning)));
    assert.match(output.note, /agentkit does not advertise Ethereum Sepolia V1 reads/);
    const evidence = fixtureReceipt("sepolia-458-evidence.receipt.json");
    const chain = sepolia458();
    chain.state.receipts[evidence.transactionHash] = evidence;
    output = expectJson(await cli(["receipt", "--tx", evidence.transactionHash, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.evidence[0].evidenceGroupId, "80");
    assert.equal(output.evidence[0].disputeId, "458", "read from disputes(80).disputeIDOnArbitratorSide");
    assert.equal(output.evidence[0].evidenceURI, EVIDENCE_URI);
  });

  // ---- evidence deadline (issue #10 item 4) ---------------------------------------------------
  it("evidence deadline: lastPeriodChange + getSubcourt(court).timesPerPeriod[0] against the latest block (Sepolia court 4: 30 s)", async () => {
    const chain = sepolia458({ timestamp: 1_795_000_010n });
    chain.state.disputes[458].lastPeriodChange = 1_795_000_000n;
    let output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--creation-tx", CREATION_458]), 0);
    assert.equal(output.evidencePeriodOpen, true);
    assert.equal(output.evidenceDeadlineUnix, 1_795_000_030);
    assert.equal(output.evidenceDeadline, new Date(1_795_000_030_000).toISOString());
    assert.equal(output.secondsLeft, 20);
    assert.equal(output.deadlineAsOfBlock, "5000");
    assert.match(output.nextStep, /^Dispute 458: evidence period closes at the earliest .*, 20 s after block 5000 .*passPeriod/);
    const subcourt = klCalls(chain, SEPOLIA).find((read) => read.functionName === "getSubcourt");
    assert.deepEqual(subcourt.args, [4n], "the dispute's own subcourt");
    output = expectJson(await cli(["receipt", "--tx", CREATION_458, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.disputes[0].evidenceDeadlineUnix, 1_795_000_030);
    assert.equal(output.disputes[0].secondsLeft, 20);
    assert.ok(output.note.includes(output.disputes[0].deadlineDetail));
  });

  it("evidence deadline: past the earliest close is negative and urgent; a later period says it has passed", async () => {
    const chain = sepolia458({ timestamp: 1_795_000_100n });
    chain.state.disputes[458].lastPeriodChange = 1_795_000_000n;
    let output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--dispute", "458"]), 0);
    assert.equal(output.secondsLeft, -70);
    assert.equal(output.checks.at(-1).status, "warn");
    assert.match(output.checks.at(-1).detail, /earliest close .* passed 70 s before block 5000.*Send evidence now/);
    chain.state.disputes[458].period = 1;
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--dispute", "458"]), 0);
    assert.equal(output.evidencePeriodOpen, false);
    assert.equal(output.evidenceDeadline, null);
    assert.equal(output.secondsLeft, null);
    assert.match(output.checks.at(-1).detail, /the evidence deadline has passed — the case is in the "commit" period/);
    assert.ok(output.warnings.some((warning) => /is in the "commit" period, not "evidence"/.test(warning)), "the existing warning stays");
    assert.doesNotMatch(output.checks.at(-1).detail, /funded appeal/, "only the appeal period mentions a new round");
    chain.state.disputes[458].period = 3;
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--dispute", "458"]), 0);
    assert.equal(output.secondsLeft, null);
    assert.match(output.checks.at(-1).detail, /the case is in the "appeal" period .*A funded appeal opens a new round, whose evidence period can close as soon as its jurors are drawn\./);
  });

  it("evidence deadline: an appeal round (votesLengths.length > 1) has no minimum evidence period → no deadline, a warning, round 0 unchanged", async () => {
    const chain = sepolia458({ timestamp: 1_795_000_010n });
    chain.state.disputes[458].lastPeriodChange = 1_795_000_000n;
    chain.state.disputes[458].votesLengths = [3n, 7n];
    let output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--dispute", "458"]), 0);
    assert.equal(output.round, 1);
    assert.equal(output.evidencePeriodOpen, true);
    assert.equal(output.deadlineAvailable, true);
    assert.equal(output.evidenceDeadline, null, "lastPeriodChange + timesPerPeriod[0] would overstate the time left");
    assert.equal(output.evidenceDeadlineUnix, null);
    assert.equal(output.secondsLeft, null);
    assert.equal(output.checks.at(-1).name, "evidence-deadline");
    assert.equal(output.checks.at(-1).status, "warn");
    assert.match(output.checks.at(-1).detail, /appeal round 1 .*no minimum length.*as soon as the jurors are drawn.*send evidence now/);
    assert.ok(output.warnings.some((warning) => /appeal round 1 .*no minimum length/.test(warning)), "a warning, not only a check");
    assert.match(output.nextStep, /^Dispute 458: appeal round 1/);
    const rounds = klCalls(chain, SEPOLIA).filter((read) => read.functionName === "getDispute");
    assert.ok(rounds.some((read) => read.args[0] === 458n), "the round count of this dispute");
    output = expectJson(await cli(["receipt", "--tx", CREATION_458, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.disputes[0].round, 1);
    assert.equal(output.disputes[0].evidenceDeadline, null);
    assert.equal(output.disputes[0].secondsLeft, null);
    assert.ok(output.warnings.some((warning) => /appeal round 1 .*no minimum length/.test(warning)));
    assert.match(output.note, /appeal round 1/);
    // Round 0 (one votesLengths entry) keeps the computed deadline.
    chain.state.disputes[458].votesLengths = [3n];
    output = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--rpc-url", rpcFor(chain), "--dispute", "458"]), 0);
    assert.equal(output.round, 0);
    assert.equal(output.evidenceDeadlineUnix, 1_795_000_030);
    assert.equal(output.secondsLeft, 20);
    assert.ok(!output.warnings.some((warning) => /appeal round/.test(warning)));
  });

  it("evidence deadline: a failed read degrades to \"deadline unavailable\" — receipt keeps the dispute ID, evidence still prepares, nothing is guessed", async () => {
    const unavailable = (output, what) => {
      assert.equal(output.deadlineAvailable, false, what);
      for (const field of ["round", "evidenceDeadline", "evidenceDeadlineUnix", "secondsLeft", "deadlineAsOfBlock"]) assert.equal(output[field], null, `${field} ${what}`);
    };
    const failures = [{ subcourtRead: new RpcError(-32005, "rate limited") }, { subcourtRead: REVERT() }, { blockRead: new HttpStatus(503, "overloaded") }, { roundsRead: REVERT() }, { roundsRead: new RpcError(-32005, "rate limited") }];
    for (const failure of failures) {
      const what = JSON.stringify(Object.keys(failure));
      const evidenceOut = expectJson(await cli(["evidence", "--evidence-uri", EVIDENCE_URI, "--dispute", "458", "--rpc-url", rpcFor(sepolia458(failure))]), 0);
      unavailable(evidenceOut, what);
      assert.equal(evidenceOut.period, "evidence", "the period read before the deadline is kept");
      assert.equal(evidenceOut.evidencePeriodOpen, true);
      assert.match(evidenceOut.transaction.data, /^0x/, "the evidence transaction is still prepared");
      assert.equal(evidenceOut.checks.at(-1).status, "warn");
      assert.match(evidenceOut.checks.at(-1).detail, /^Dispute 458: evidence deadline unavailable — reading the evidence deadline of dispute 458 on Ethereum Sepolia failed .*No deadline is reported rather than a guessed one/);
      assert.ok(evidenceOut.warnings.some((warning) => /evidence deadline unavailable/.test(warning)));
      // receipt reads getDispute itself before the deadline, so a round-count failure fails that
      // earlier read (pre-existing behaviour); the deadline-only failures must not fail receipt.
      if (failure.roundsRead) continue;
      const receiptOut = expectJson(await cli(["receipt", "--tx", CREATION_458, "--rpc-url", rpcFor(sepolia458(failure))]), 0);
      assert.equal(receiptOut.disputes[0].disputeId, "458", `the dispute ID survives ${what}`);
      assert.equal(receiptOut.disputes[0].evidenceGroupId, "80");
      unavailable(receiptOut.disputes[0], what);
      assert.equal(receiptOut.disputes[0].period, "evidence", "the period receipt read itself is kept");
      assert.match(receiptOut.note, /evidence deadline unavailable/);
      assert.ok(receiptOut.warnings.some((warning) => /evidence deadline unavailable/.test(warning)));
    }
  });

  it("receipt: warns when the court fell back or extra jurors were bought", async () => {
    const chain = gnosis454();
    chain.state.disputes[454] = { ...chain.state.disputes[454], subcourtID: 0n, seats: 5n };
    const output = expectJson(await cli(["receipt", "--tx", CREATION_454, "--rpc-url", rpcFor(chain)]), 0);
    assert.ok(output.warnings.some((warning) => /asked for court 13, KlerosLiquid records court 0/.test(warning)));
    assert.ok(output.warnings.some((warning) => /5 juror seats in round 0 for 2 requested/.test(warning)));
  });

  it("receipt: reverted, unrelated, foreign-arbitrable and non-URI evidence transactions block with exit 2", async () => {
    const reverted = TX(0xbad);
    let output = expectJson(await cli(["receipt", "--tx", reverted, "--rpc-url", rpcFor(v1Chain(GNOSIS, { receipts: { [reverted]: receiptOf(reverted, { status: "0x0", to: GNOSIS.proxy }) } }))], { spawn: true }), 2);
    assert.deepEqual(output.blocking, [`Transaction ${reverted} REVERTED: nothing was created or submitted. Do not report success.`]);
    const unrelated = TX(0x1234);
    output = expectJson(await cli(["receipt", "--tx", unrelated, "--rpc-url", rpcFor(v1Chain(GNOSIS, { receipts: { [unrelated]: receiptOf(unrelated, { to: OTHER }) } }))]), 2);
    assert.match(output.blocking[0], /emitted no KlerosLiquid DisputeCreation and no ArbitrableProxy Evidence/);
    const foreign = TX(0x5151);
    const creationTopic = "0x141dfc18aa6a56fc816f44f0e9e2f1ebc92b15ab167770e17db5b084c10ed995";
    const log = { address: GNOSIS.kl, topics: [creationTopic, `0x${word(9)}`, `0x${"0".repeat(24)}${OTHER.slice(2).toLowerCase()}`], data: "0x" };
    output = expectJson(await cli(["receipt", "--tx", foreign, "--rpc-url", rpcFor(v1Chain(GNOSIS, { receipts: { [foreign]: receiptOf(foreign, { to: OTHER, logs: [log] }) } }))]), 2);
    assert.deepEqual(output.disputes, [{ disputeId: "9", arbitrable: OTHER, viaAllowlistedProxy: false, evidenceGroupId: null }]);
    assert.match(output.blocking[0], /created dispute 9 through another arbitrable/);
    const raw = TX(0xe1);
    const evidenceTopic = "0xdccf2f8b2cc26eafcd61905cba744cff4b81d14740725f6376390dc6298a6a3c";
    const inline = { address: GNOSIS.proxy, topics: [evidenceTopic, `0x${word(BigInt(GNOSIS.kl))}`, `0x${word(81)}`, `0x${word(BigInt(FROM))}`], data: encodeAbiParameters([{ type: "string" }], ['{"name":"inline JSON"}']) };
    output = expectJson(await cli(["receipt", "--tx", raw, "--rpc-url", rpcFor(gnosis454({ receipts: { [raw]: receiptOf(raw, { to: GNOSIS.proxy, logs: [inline] }) } }))]), 2);
    assert.equal(output.evidence[0].isIpfsUri, false);
    assert.match(output.blocking[0], /does not carry an \/ipfs\/<CID> URI/);
  });

  it("receipt: a pruned RPC (tx known, receipt missing) is a network error that says so; an unknown tx is an input error", async () => {
    const hash = TX(0x777);
    const tx = {
      hash, from: FROM, to: SEPOLIA.proxy, blockNumber: hex(12_155_939n), blockHash: `0x${"ef".repeat(32)}`, transactionIndex: "0x56",
      nonce: "0x3c2", value: "0x0", gas: "0x37d372", maxFeePerGas: "0x19", maxPriorityFeePerGas: "0x2", input: "0x", type: "0x2",
      chainId: hex(SEPOLIA.chainId), accessList: [], v: "0x0", r: ZERO_WORD, s: ZERO_WORD, yParity: "0x0",
    };
    let output = expectJson(await cli(["receipt", "--tx", hash, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { transactions: { [hash]: tx } }))]), 1);
    assert.equal(output.kind, "network");
    assert.match(output.error, /is mined on Ethereum Sepolia \(block 12155939\), but this RPC returned no receipt for it: it has pruned old receipts/);
    output = expectJson(await cli(["receipt", "--tx", TX(0x404), "--rpc-url", rpcFor(v1Chain(SEPOLIA))]), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /no transaction 0x0+404 on Ethereum Sepolia/);
  });

  // ---- redaction -------------------------------------------------------------------------------
  it("a short RPC key (path, query, userinfo) never reaches stdout/stderr, even echoed by the node and with DEBUG=1", async () => {
    const echoing = (keys) => {
      const chain = v1Chain(GNOSIS);
      return {
        ...chain,
        handle(method, params, request) {
          if (method !== "eth_chainId") return chain.handle(method, params, request);
          const auth = request.authorization ? Buffer.from(request.authorization.replace(/^Basic /, ""), "base64").toString() : "";
          throw new RpcError(-32000, `invalid key ${[...keys, auth].join(" ")} for http://127.0.0.1${request.url}`);
        },
      };
    };
    for (const [makeUrl, secrets] of [
      [(base) => `${base}/v2/ab12c`, ["ab12c"]],
      [(base) => `${base}?key=x9z`, ["x9z"]],
      [(base) => base.replace("http://", "http://u5r:pw9@"), ["u5r", "pw9"]],
    ]) {
      for (const asProcess of [false, true]) {
        const result = await cli(["quote", "--case", gnosisCase, "--rpc-url", makeUrl(rpcFor(echoing(secrets)))], { spawn: asProcess, env: { DEBUG: "1" } });
        const output = expectJson(result, 1);
        assert.match(output.error, /invalid key <redacted>/);
        for (const secret of secrets) assert.ok(!result.out.includes(secret), `${secret} leaked:\n${result.out}`);
      }
    }
  });
});
