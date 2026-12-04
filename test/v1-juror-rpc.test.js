// Behaviour tests for the kleros-v1-juror helper's on-chain commands — fully offline.
//
// Harness (test-only; test/ is stripped from master):
// - RPC: test/helpers/rpc-stub.js, an in-process JSON-RPC server. Each test builds
//   its own chain model with `v1Chain()` below and passes the stub URL through the
//   CLI's normal --rpc-url. The model answers eth_chainId, bytecode, the EIP-1967
//   slot, KlerosLiquid / token / faucet reads (decoded by selector with viem),
//   Draw logs, eth_call simulations (it re-implements the contract checks that
//   decide a revert), eth_call at a past block (`history`, `statePrunedBelow`),
//   receipts and transactions, as a Gnosis or Sepolia node would.
//   Its ABIs and addresses are written out here independently of the helper, so a
//   drifted ABI, address or pin in the helper makes these tests fail. Court
//   parameters come from the live 2026-11-26 reads in
//   test/fixtures/kleros-v1-juror/courts-2026-11-26.json.
// - Runner: most tests call the helper's exported `main(argv)` in-process; the
//   exit-code tests spawn the helper as a real process (node + tsx loader).
// The helper has no flag, env var or config that touches any of this.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { startRpcStub, RpcError, HttpStatus } = require("./helpers/rpc-stub.js");

const scriptsDir = path.join(__dirname, "..", "kleros-v1-juror", "scripts");
const script = path.join(scriptsDir, "v1-juror.ts");
const tsxLoader = path.join(scriptsDir, "node_modules", "tsx", "dist", "loader.mjs");
const viemEntry = path.join(scriptsDir, "node_modules", "viem");
const haveDeps = fs.existsSync(tsxLoader) && fs.existsSync(viemEntry);
if (!haveDeps && process.env.CI) {
  throw new Error("CI is set but kleros-v1-juror/scripts deps are missing: run `npm ci --prefix kleros-v1-juror/scripts` before `npm test`");
}
const skipReason = haveDeps ? false : "helper deps missing: run `npm ci --prefix kleros-v1-juror/scripts`";
const viem = haveDeps ? require(viemEntry) : {};
const {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, encodePacked,
  getAddress, keccak256, numberToHex, pad, parseAbi, parseAbiParameters, recoverMessageAddress, stringToHex,
} = viem;
const { privateKeyToAccount } = haveDeps ? require(require.resolve("viem/accounts", { paths: [scriptsDir] })) : {};
const COURTS = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "kleros-v1-juror", "courts-2026-11-26.json"), "utf8"));

// ---------------------------------------------------------------------------
// Independent copy of the deployments (verified on chain 2026-11-26). Literal on purpose.
// ---------------------------------------------------------------------------
const GNOSIS = {
  key: "gnosis", chainId: 100, mapping: true,
  kl: "0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002",
  pin: "0x87E1bfEB31Ac4FA857a08471847122ec338F3cF2",
  token: "0xcb3231aBA3b451343e0Fddfc45883c842f223846",
  tokenPin: "0xad17051DBA7d6992DaB13a0989ecB8E3B2aE519B", // stPNK (WrappedPinakion) EIP-1967 implementation
  xPnk: "0x37b60f4E9A31A64cCc0024dce7D0fD07eAA0F7B3",
  faucet: null,
  courts: COURTS.gnosis,
};
const SEPOLIA = {
  key: "sepolia", chainId: 11155111, mapping: false,
  kl: "0x90992fb4E15ce0C59aEFfb376460Fda4Ee19C879",
  pin: null,
  token: "0xA1eE4D32bdBcA69cdb445D66fAA3804aFFa24bFE",
  tokenPin: null,
  xPnk: null,
  faucet: "0x776e5853e3d61B2dFB22Bcf872a43bF9A1231e52",
  courts: COURTS.sepolia,
};
const EIP1967_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const JUROR = haveDeps ? getAddress("0x00000000000000000000000000000000000000aa") : "";
const OTHER = haveDeps ? getAddress("0x00000000000000000000000000000000000000bb") : "";
const ARBITRABLE = haveDeps ? getAddress("0x00000000000000000000000000000000000000cc") : "";
const NOBODY = haveDeps ? getAddress("0x00000000000000000000000000000000000000dd") : "";
const ZERO = "0x0000000000000000000000000000000000000000";
const ZERO_WORD = `0x${"0".repeat(64)}`;
const E18 = 10n ** 18n;
const TX = (n) => `0x${n.toString(16).padStart(64, "0")}`;
const NOW = 1_800_000_000n;

const klAbi = haveDeps ? parseAbi([
  "function phase() view returns (uint8)",
  "function lastPhaseChange() view returns (uint256)",
  "function minStakingTime() view returns (uint256)",
  "function maxDrawingTime() view returns (uint256)",
  "function disputesWithoutJurors() view returns (uint256)",
  "function nextDelayedSetStake() view returns (uint256)",
  "function lastDelayedSetStake() view returns (uint256)",
  "function delayedSetStakes(uint256) view returns (address account, uint96 subcourtID, uint128 stake)",
  "function MAX_STAKE_PATHS() view returns (uint256)",
  "function pinakion() view returns (address)",
  "function courts(uint256) view returns (uint96 parent, bool hiddenVotes, uint256 minStake, uint256 alpha, uint256 feeForJuror, uint256 jurorsForCourtJump)",
  "function getSubcourt(uint96 _subcourtID) view returns (uint256[] children, uint256[4] timesPerPeriod)",
  "function disputes(uint256) view returns (uint96 subcourtID, address arbitrated, uint256 numberOfChoices, uint8 period, uint256 lastPeriodChange, uint256 drawsInRound, uint256 commitsInRound, bool ruled)",
  "function getDispute(uint256 _disputeID) view returns (uint256[] votesLengths, uint256[] tokensAtStakePerJuror, uint256[] totalFeesForJurors, uint256[] votesInEachRound, uint256[] repartitionsInEachRound, uint256[] penaltiesInEachRound)",
  "function getVote(uint256 _disputeID, uint256 _appeal, uint256 _voteID) view returns (address account, bytes32 commit, uint256 choice, bool voted)",
  "function getVoteCounter(uint256 _disputeID, uint256 _appeal) view returns (uint256 winningChoice, uint256[] counts, bool tied)",
  "function jurors(address) view returns (uint256 stakedTokens, uint256 lockedTokens)",
  "function getJuror(address _account) view returns (uint96[] subcourtIDs)",
  "function stakeOf(address _account, uint96 _subcourtID) view returns (uint256 stake)",
  "function setStake(uint96 _subcourtID, uint128 _stake)",
  "function castCommit(uint256 _disputeID, uint256[] _voteIDs, bytes32 _commit)",
  "function castVote(uint256 _disputeID, uint256[] _voteIDs, uint256 _choice, uint256 _salt)",
  "function passPeriod(uint256 _disputeID)",
  "event StakeSet(address indexed _address, uint256 _subcourtID, uint128 _stake, uint256 _newTotalStake)",
  "event Draw(address indexed _address, uint256 indexed _disputeID, uint256 _appeal, uint256 _voteID)",
]) : [];
const tokenAbi = haveDeps ? parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function controller() view returns (address)",
  "function decimals() view returns (uint8)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function xPinakion() view returns (address)",
  "function deposit(uint256 _amount)",
  "function withdraw(uint256 _amount)",
  "function transfer(address _recipient, uint256 _amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]) : [];
const faucetAbi = haveDeps ? parseAbi([
  "function request()",
  "function balance() view returns (uint256)",
  "function withdrewAlready(address) view returns (bool)",
]) : [];

// ---------------------------------------------------------------------------
// Chain model
// ---------------------------------------------------------------------------
const hex = (value) => numberToHex(BigInt(value));
const revertError = (reason = "") => new RpcError(3, reason ? `execution reverted: ${reason}` : "execution reverted", "0x");
// What publicnode Sepolia (reth) answered on 2026-11-26 for an out-of-range array read.
const invalidOpcode = () => new RpcError(-32003, "EVM error: InvalidFEOpcode");
const commitOf = (choice, salt) => keccak256(encodePacked(["uint256", "uint256"], [BigInt(choice), BigInt(salt)]));
const seat = (account, extra = {}) => ({ account, commit: ZERO_WORD, choice: 0n, voted: false, ...extra });

/// A dispute; `rounds[r]` lists its seats (vote ID = index).
function dispute({ court = 21n, choices = 2n, period = 1, lastPeriodChange = NOW - 100n, ruled = false, rounds, tokensAtStake } = {}) {
  return { court: BigInt(court), arbitrated: ARBITRABLE, choices: BigInt(choices), period, lastPeriodChange: BigInt(lastPeriodChange), ruled, rounds, tokensAtStake };
}
const drawLog = (address, disputeId, round, voteId, blockNumber) => ({ address, disputeId: BigInt(disputeId), round: BigInt(round), voteId: BigInt(voteId), blockNumber: BigInt(blockNumber) });

/// A healthy KlerosLiquid deployment on `net`; override any field per test.
function v1Chain(net, overrides = {}) {
  const courts = Object.fromEntries(Object.entries(net.courts.courts).map(([id, c]) => [id, {
    parent: BigInt(c.parent), hiddenVotes: c.hiddenVotes, minStake: BigInt(c.minStake), alpha: BigInt(c.alpha), fee: BigInt(c.feeForJuror),
    jump: BigInt(c.jurorsForCourtJump), children: c.children.map(BigInt), times: c.timesPerPeriod.map(BigInt),
  }]));
  const state = {
    chainId: net.chainId,
    blockNumber: 1_000_000n,
    timestamp: NOW,
    code: Object.fromEntries([net.kl, net.token, net.xPnk, net.faucet].filter(Boolean).map((address) => [getAddress(address), "0x6080"])),
    implementation: net.pin,
    tokenImplementation: net.tokenPin,
    pinakion: net.token,
    controller: net.kl,
    decimals: 18,
    xPinakion: net.xPnk,
    phase: 0,
    lastPhaseChange: NOW - 4_000n,
    minStakingTime: net.key === "gnosis" ? 3600n : 60n,
    maxDrawingTime: net.key === "gnosis" ? 7200n : 600n,
    disputesWithoutJurors: 0n,
    maxStakePaths: 4n,
    delayed: {}, // index -> [account, court, stake]
    nextDelayed: 10n,
    lastDelayed: 9n,
    courtCount: BigInt(net.courts.courtCount),
    courts,
    disputes: {}, // id -> dispute()
    jurors: {}, // address -> { staked, locked, courts: [], stakes: { court: amount } }
    balances: {}, // stake token: address -> amount
    native: {}, // address -> wei (default 1 native)
    xBalances: {},
    allowances: {}, // xPNK owner -> amount approved to stPNK
    faucetBalance: 899_220_000n * E18,
    withdrew: {},
    drawLogs: [],
    maxLogRange: null, // the RPC refuses larger getLogs ranges
    prunedBelow: null, // the RPC no longer serves logs below this block
    history: [], // [{ before, disputes }]: an eth_call at a block below `before` reads these disputes (first match)
    statePrunedBelow: null, // an eth_call at a block below this one fails as publicnode Sepolia answered (code 4444)
    receipts: {},
    txs: {},
    estimateGas: 120_000n,
    ...overrides,
  };
  const oob = () => (net.mapping ? revertError("") : invalidOpcode()); // out-of-range array read
  const reply = (abi, functionName, value) => encodeFunctionResult({ abi, functionName, result: value });
  const jurorOf = (address) => state.jurors[getAddress(address)] ?? { staked: 0n, locked: 0n, courts: [], stakes: {} };
  const balanceOf = (address) => state.balances[getAddress(address)] ?? 0n;
  const disputeOf = (id) => {
    const d = state.disputes[String(id)];
    if (!d && !net.mapping) throw oob();
    return d;
  };
  const voteOf = (id, round, voteId) => {
    const d = disputeOf(id);
    const s = d?.rounds?.[Number(round)]?.[Number(voteId)];
    if (!s) throw oob(); // votes[appeal][voteID] out of range
    return s;
  };
  // eth_call simulation of the state-changing functions: the checks that decide
  // a revert in xKlerosLiquid / KlerosLiquid, the faucet and the tokens.
  const simulate = (to, from, decoded) => {
    const [a0, a1, a2, a3] = decoded.args ?? [];
    switch (decoded.functionName) {
      case "setStake": {
        if (BigInt(a0) >= state.courtCount) throw revertError("");
        if (state.phase !== 0) return "0x"; // queued as a delayed set stake
        const juror = jurorOf(from);
        const court = state.courts[String(a0)];
        const current = juror.stakes[String(a0)] ?? 0n;
        const total = juror.staked - current + a1;
        if (a1 !== 0n && a1 < court.minStake) throw revertError("");
        if (a1 !== 0n && current === 0n && BigInt(juror.courts.length) >= state.maxStakePaths) throw revertError("");
        if (a1 !== 0n && balanceOf(from) < total) throw revertError("");
        return "0x";
      }
      case "castCommit": {
        const d = disputeOf(a0);
        if (!d || d.period !== 1) throw revertError("");
        if (a2 === ZERO_WORD) throw revertError("");
        const round = d.rounds[d.rounds.length - 1];
        for (const id of a1) {
          const s = round[Number(id)];
          if (!s) throw oob();
          if (getAddress(s.account) !== getAddress(from)) throw revertError("The caller has to own the vote.");
          if (s.commit !== ZERO_WORD) throw revertError("Already committed this vote.");
        }
        return "0x";
      }
      case "castVote": {
        const d = disputeOf(a0);
        if (!d || d.period !== 2) throw revertError("");
        if (a1.length === 0) throw revertError("");
        if (a2 > d.choices) throw revertError("The choice has to be less than or equal to the number of choices for the dispute.");
        const round = d.rounds[d.rounds.length - 1];
        for (const id of a1) {
          const s = round[Number(id)];
          if (!s) throw oob();
          if (getAddress(s.account) !== getAddress(from)) throw revertError("The caller has to own the vote.");
          if (state.courts[String(d.court)].hiddenVotes && s.commit !== commitOf(a2, a3)) throw revertError("The commit must match the choice in subcourts with hidden votes.");
          if (s.voted) throw revertError("Vote already cast.");
        }
        return "0x";
      }
      case "approve": return reply(tokenAbi, "approve", true);
      case "deposit": {
        const owner = getAddress(from);
        if ((state.allowances[owner] ?? 0n) < a0 || (state.xBalances[owner] ?? 0n) < a0) throw revertError("Sender does not have enough approved funds.");
        return "0x";
      }
      case "request": {
        if (state.withdrew[getAddress(from)]) throw revertError("You have used this faucet already. If you need more tokens, please use another address.");
        return "0x";
      }
      default: throw revertError("");
    }
  };
  const call = (tx) => {
    const to = getAddress(tx.to);
    const from = tx.from ? getAddress(tx.from) : ZERO;
    if (!state.code[to]) return "0x";
    if (to === getAddress(net.kl)) {
      let decoded;
      try { decoded = decodeFunctionData({ abi: klAbi, data: tx.data }); } catch { throw revertError(""); }
      const [a0, a1, a2] = decoded.args ?? [];
      switch (decoded.functionName) {
        case "phase": return reply(klAbi, "phase", state.phase);
        case "lastPhaseChange": return reply(klAbi, "lastPhaseChange", state.lastPhaseChange);
        case "minStakingTime": return reply(klAbi, "minStakingTime", state.minStakingTime);
        case "maxDrawingTime": return reply(klAbi, "maxDrawingTime", state.maxDrawingTime);
        case "disputesWithoutJurors": return reply(klAbi, "disputesWithoutJurors", state.disputesWithoutJurors);
        case "nextDelayedSetStake": return reply(klAbi, "nextDelayedSetStake", state.nextDelayed);
        case "lastDelayedSetStake": return reply(klAbi, "lastDelayedSetStake", state.lastDelayed);
        case "delayedSetStakes": {
          const row = state.delayed[String(a0)];
          return reply(klAbi, "delayedSetStakes", row ? [row[0], row[1], row[2]] : [ZERO, 0n, 0n]);
        }
        case "MAX_STAKE_PATHS": return reply(klAbi, "MAX_STAKE_PATHS", state.maxStakePaths);
        case "pinakion": return reply(klAbi, "pinakion", state.pinakion);
        case "courts": case "getSubcourt": {
          if (BigInt(a0) >= state.courtCount) throw oob();
          const c = state.courts[String(a0)] ?? { parent: 0n, hiddenVotes: false, minStake: 1n, alpha: 0n, fee: 1n, jump: 1n, children: [], times: [1n, 1n, 1n, 1n] };
          return decoded.functionName === "courts"
            ? reply(klAbi, "courts", [c.parent, c.hiddenVotes, c.minStake, c.alpha, c.fee, c.jump])
            : reply(klAbi, "getSubcourt", [c.children, c.times]);
        }
        case "disputes": {
          const d = disputeOf(a0);
          if (!d) return reply(klAbi, "disputes", [0n, ZERO, 0n, 0, 0n, 0n, 0n, false]);
          const round = d.rounds[d.rounds.length - 1];
          return reply(klAbi, "disputes", [d.court, d.arbitrated, d.choices, d.period, d.lastPeriodChange, BigInt(round.filter((s) => s.account !== ZERO).length), BigInt(round.filter((s) => s.commit !== ZERO_WORD).length), d.ruled]);
        }
        case "getDispute": {
          const d = disputeOf(a0);
          if (!d) return reply(klAbi, "getDispute", [[], [], [], [], [], []]);
          const court = state.courts[String(d.court)];
          const lock = d.tokensAtStake ?? d.rounds.map(() => (court.minStake * court.alpha) / 10_000n);
          const zeros = d.rounds.map(() => 0n);
          return reply(klAbi, "getDispute", [d.rounds.map((r) => BigInt(r.length)), lock, zeros, zeros, zeros, zeros]);
        }
        case "getVote": {
          const s = voteOf(a0, a1, a2);
          return reply(klAbi, "getVote", [s.account, s.commit, s.choice, s.voted]);
        }
        case "jurors": { const j = jurorOf(a0); return reply(klAbi, "jurors", [j.staked, j.locked]); }
        case "getJuror": return reply(klAbi, "getJuror", jurorOf(a0).courts.map(BigInt));
        case "stakeOf": return reply(klAbi, "stakeOf", jurorOf(a0).stakes[String(a1)] ?? 0n);
        default: return simulate(to, from, decoded);
      }
    }
    if (to === getAddress(net.token) || (net.xPnk && to === getAddress(net.xPnk))) {
      let decoded;
      try { decoded = decodeFunctionData({ abi: tokenAbi, data: tx.data }); } catch { throw revertError(""); }
      const isX = net.xPnk && to === getAddress(net.xPnk);
      const [a0, a1] = decoded.args ?? [];
      switch (decoded.functionName) {
        case "balanceOf": {
          if (isX) return reply(tokenAbi, "balanceOf", state.xBalances[getAddress(a0)] ?? 0n);
          if (net.faucet && getAddress(a0) === getAddress(net.faucet)) return reply(tokenAbi, "balanceOf", state.faucetBalance);
          return reply(tokenAbi, "balanceOf", balanceOf(a0));
        }
        case "controller": return reply(tokenAbi, "controller", state.controller);
        case "decimals": return reply(tokenAbi, "decimals", state.decimals);
        case "xPinakion": if (!net.xPnk || isX) throw revertError(""); return reply(tokenAbi, "xPinakion", state.xPinakion);
        case "allowance": return reply(tokenAbi, "allowance", getAddress(a1) === getAddress(net.token) ? state.allowances[getAddress(a0)] ?? 0n : 0n);
        default: return simulate(to, from, decoded);
      }
    }
    if (net.faucet && to === getAddress(net.faucet)) {
      let decoded;
      try { decoded = decodeFunctionData({ abi: faucetAbi, data: tx.data }); } catch { throw revertError(""); }
      switch (decoded.functionName) {
        case "balance": return reply(faucetAbi, "balance", state.faucetBalance);
        case "withdrewAlready": return reply(faucetAbi, "withdrewAlready", Boolean(state.withdrew[getAddress(decoded.args[0])]));
        default: return simulate(to, from, decoded);
      }
    }
    return "0x";
  };
  /// eth_call at a past block (viem sends "latest" unless a blockNumber is given).
  const atBlock = (tag, run) => {
    if (typeof tag !== "string" || !tag.startsWith("0x")) return run();
    const number = BigInt(tag);
    if (state.statePrunedBelow !== null && number < state.statePrunedBelow) throw new RpcError(4444, `pruned history unavailable: requested ${number}, earliest available ${state.statePrunedBelow}`);
    const past = state.history.find((entry) => number < entry.before);
    if (!past) return run();
    const disputes = state.disputes;
    state.disputes = past.disputes;
    try { return run(); } finally { state.disputes = disputes; }
  };
  const block = () => ({
    number: hex(state.blockNumber), hash: `0x${"ab".repeat(32)}`, parentHash: ZERO_WORD, timestamp: hex(state.timestamp),
    baseFeePerGas: hex(1_000_000_000n), gasLimit: hex(30_000_000n), gasUsed: "0x0", miner: ZERO,
    nonce: "0x0000000000000000", difficulty: "0x0", totalDifficulty: "0x1", extraData: "0x", mixHash: ZERO_WORD,
    logsBloom: `0x${"0".repeat(512)}`, sha3Uncles: ZERO_WORD, stateRoot: ZERO_WORD, transactionsRoot: ZERO_WORD,
    receiptsRoot: ZERO_WORD, size: "0x1", transactions: [], uncles: [],
  });
  const drawTopic = encodeEventTopics({ abi: klAbi, eventName: "Draw" })[0];
  const getLogs = (filter) => {
    const from = BigInt(filter.fromBlock);
    const to = BigInt(filter.toBlock);
    if (state.prunedBelow !== null && from < state.prunedBelow) throw new RpcError(-32000, "pruned history unavailable");
    if (state.maxLogRange !== null && to - from + 1n > state.maxLogRange) throw new RpcError(-32000, `exceed maximum block range: ${state.maxLogRange}`);
    if (getAddress(filter.address) !== getAddress(net.kl)) return [];
    const [topic0, topic1, topic2] = filter.topics ?? [];
    if (topic0 && topic0.toLowerCase() !== drawTopic.toLowerCase()) return [];
    return state.drawLogs
      .filter((log) => log.blockNumber >= from && log.blockNumber <= to)
      .filter((log) => !topic1 || pad(log.address.toLowerCase(), { size: 32 }) === topic1.toLowerCase())
      .filter((log) => !topic2 || pad(hex(log.disputeId), { size: 32 }) === topic2.toLowerCase())
      .map((log, index) => ({
        address: net.kl,
        topics: encodeEventTopics({ abi: klAbi, eventName: "Draw", args: { _address: log.address, _disputeID: log.disputeId } }),
        data: encodeAbiParameters(parseAbiParameters("uint256, uint256"), [log.round, log.voteId]),
        blockNumber: hex(log.blockNumber), blockHash: `0x${"cd".repeat(32)}`, transactionHash: TX(0xd000 + index), transactionIndex: "0x0", logIndex: hex(index), removed: false,
      }));
  };
  return {
    state,
    handle(method, params) {
      switch (method) {
        case "eth_chainId": return hex(state.chainId);
        case "net_version": return String(state.chainId);
        case "eth_blockNumber": return hex(state.blockNumber);
        case "eth_getBlockByNumber": return block();
        case "eth_getBalance": return hex(state.native[getAddress(params[0])] ?? E18);
        case "eth_getCode": return state.code[getAddress(params[0])] ?? "0x";
        case "eth_getStorageAt": {
          const [address, slot] = params;
          if (slot.toLowerCase() !== EIP1967_SLOT) return ZERO_WORD;
          const implementation = getAddress(address) === getAddress(net.kl) ? state.implementation : getAddress(address) === getAddress(net.token) ? state.tokenImplementation : null;
          return implementation ? pad(implementation.toLowerCase(), { size: 32 }) : ZERO_WORD;
        }
        case "eth_call": return atBlock(params[1], () => call(params[0]));
        case "eth_estimateGas": return hex(state.estimateGas);
        case "eth_getLogs": return getLogs(params[0]);
        case "eth_getTransactionReceipt": return state.receipts[params[0].toLowerCase()] ?? null;
        case "eth_getTransactionByHash": return state.txs[params[0].toLowerCase()] ?? null;
        default: throw new RpcError(-32601, `the method ${method} does not exist/is not available`);
      }
    },
  };
}

/// Register a mined transaction (receipt + transaction) in the model.
function mined(chain, hash, { from = JUROR, to, input, logs = [], status = "0x1", block = 990_000n }) {
  const blockHash = `0x${"cd".repeat(32)}`;
  const blockNumber = hex(block);
  chain.state.txs[hash] = {
    hash, nonce: "0x1", blockHash, blockNumber, transactionIndex: "0x0", from, to, value: "0x0", gas: "0x30d40",
    gasPrice: "0x3b9aca00", input, v: "0x1b", r: `0x${"11".repeat(32)}`, s: `0x${"22".repeat(32)}`, type: "0x0",
  };
  chain.state.receipts[hash] = {
    transactionHash: hash, transactionIndex: "0x0", blockHash, blockNumber, from, to,
    cumulativeGasUsed: "0x30d40", gasUsed: "0x30d40", effectiveGasPrice: "0x3b9aca00", contractAddress: null,
    logs: logs.map((log, index) => ({ ...log, blockNumber, blockHash, transactionHash: hash, transactionIndex: "0x0", logIndex: hex(index), removed: false })),
    logsBloom: `0x${"0".repeat(512)}`, status, type: "0x0",
  };
}

// ---------------------------------------------------------------------------
// CLI runner
// ---------------------------------------------------------------------------
function spawnCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(tsxLoader).href, script, ...args], {
      env: { ...process.env, DEBUG: "", ...env },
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
let queue = Promise.resolve();
function inProcessCli(args) {
  const runOnce = async () => {
    let stdout = "";
    let stderr = "";
    const { log, error } = console;
    console.log = (...parts) => { stdout += `${parts.join(" ")}\n`; };
    console.error = (...parts) => { stderr += `${parts.join(" ")}\n`; };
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
const cli = (args, { spawn: asProcess = false, env } = {}) => (asProcess ? spawnCli(args, env) : inProcessCli(args));
const expectJson = (result, code) => {
  assert.equal(result.code, code, result.out);
  assert.ok(result.json, `stdout is not one JSON object:\n${result.out}`);
  return result.json;
};

/// Every textual form of `salt` that must never be printed.
function saltForms(salt) {
  const h = salt.toString(16);
  return [salt.toString(10), h, h.padStart(64, "0")];
}
function assertNoSalt(result, salt, label = "") {
  const text = result.out.toLowerCase();
  for (const form of saltForms(salt)) assert.ok(!text.includes(form.toLowerCase()), `${label} printed the salt (${form.slice(0, 8)}…):\n${result.out}`);
}

describe("kleros-v1-juror on-chain behaviour (stubbed RPC)", { skip: skipReason, concurrency: Math.max(2, os.availableParallelism?.() ?? 4) }, () => {
  let stub;
  let dir;
  let saltFile; // a real random salt, 0600
  let salt;
  before(async () => {
    const { tsImport } = require(path.join(scriptsDir, "node_modules", "tsx", "dist", "esm", "api", "index.cjs"));
    helperModule = await tsImport(script, __filename);
    stub = await startRpcStub();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "v1j-rpc-"));
    salt = BigInt(`0x${crypto.randomBytes(32).toString("hex")}`);
    saltFile = path.join(dir, "salt.txt");
    fs.writeFileSync(saltFile, `0x${salt.toString(16).padStart(64, "0")}\n`, { mode: 0o600 });
  });
  after(async () => {
    await stub?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  const rpcFor = (chain) => stub.url(chain);
  const sent = (chain) => chain.requests.filter((r) => /send(Raw)?Transaction|eth_sign/.test(r.method));
  const tmp = (name) => path.join(dir, `${crypto.randomUUID()}-${name}`);

  // ---- network identity ----------------------------------------------------
  it("refuses Ethereum mainnet (not enabled), an unknown chain, and a contradicting --network", async () => {
    const refusal = "Ethereum mainnet (chain 1) is not enabled in this skill. Use gnosis (chain 100, production) or sepolia (chain 11155111, test).";
    const status = (rpc, ...extra) => cli(["status", "--address", JUROR, "--rpc-url", rpc, ...extra]);
    let output = expectJson(await status(rpcFor(v1Chain(GNOSIS, { chainId: 1 }))), 1);
    assert.equal(output.kind, "input");
    assert.equal(output.error, refusal);
    output = expectJson(await status(rpcFor(v1Chain(GNOSIS, { chainId: 137 }))), 1);
    assert.match(output.error, /RPC chain 137 has no Kleros V1 deployment in this skill; supported: Gnosis \(100\), Ethereum Sepolia \(11155111\)/);
    output = expectJson(await status(rpcFor(v1Chain(SEPOLIA)), "--network", "gnosis"), 1);
    assert.match(output.error, /--network gnosis \(100\) contradicts the RPC chain 11155111 \(Ethereum Sepolia\)/);
    output = expectJson(await status(rpcFor(v1Chain(GNOSIS)), "--network", "ethereum"), 1);
    assert.equal(output.kind, "input");
    assert.equal(output.error, refusal);
  });

  it("the removed check and court commands and the --vote-ids assertion on commit / reveal / vote are usage errors", async () => {
    for (const args of [["check", "--rpc-url", "http://127.0.0.1:9"], ["court", "--court", "21", "--rpc-url", "http://127.0.0.1:9"]]) {
      assert.match(expectJson(await cli(args), 64).error, /^unknown command: (check|court); commands: status, seats, stake, wrap, faucet, new-salt, commit, reveal, vote, justify, receipt$/);
    }
    for (const [command, ...salt] of [["commit", "--salt-file", saltFile], ["reveal", "--salt-file", saltFile], ["vote"]]) {
      const output = expectJson(await cli([command, "--dispute", "7", "--choice", "1", ...salt, "--address", JUROR, "--rpc-url", "http://127.0.0.1:9", "--vote-ids", "0"]), 64);
      assert.match(output.error, new RegExp(`^unknown flag --vote-ids for ${command}`));
    }
  });

  // ---- deployment verification (run by every command) -----------------------
  it("status: verifies bytecode, the Gnosis implementation pins and token wiring, then reports the phase", async () => {
    const chain = v1Chain(GNOSIS, { phase: 0, disputesWithoutJurors: 2n, nextDelayed: 462n, lastDelayed: 461n });
    const output = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.ok, true);
    assert.equal(output.network.chainId, 100);
    assert.deepEqual(output.checks.map((c) => [c.name, c.status]), [["bytecode", "ok"], ["kleros-liquid-implementation", "ok"], ["stake-token-implementation", "ok"], ["token-wiring", "ok"]]);
    assert.deepEqual(Object.keys(output.phase), ["id", "name", "stakeChangesApplyNow", "note"]);
    assert.equal(output.phase.name, "staking");
    assert.equal(output.phase.stakeChangesApplyNow, true);
    assert.match(output.phase.note, /once 3600 s have passed since the last phase change .*a dispute needs jurors \(now 2\)/);
    assert.equal(output.pendingStakeChanges.queue.total, "0");
    assert.ok(!output.warnings.some((w) => /test network/.test(w)), "Gnosis is production");
    // Both implementation slots were read on the allowlisted proxies.
    for (const proxy of [GNOSIS.kl, GNOSIS.token]) {
      assert.ok(chain.requests.some((r) => r.method === "eth_getStorageAt" && getAddress(r.params[0]) === getAddress(proxy) && r.params[1].toLowerCase() === EIP1967_SLOT), proxy);
    }
    const sep = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { phase: 2 }))]), 0);
    assert.deepEqual(sep.checks.map((c) => c.name), ["bytecode", "token-wiring"], "Sepolia KlerosLiquid and test PNK are not proxies");
    assert.equal(sep.phase.name, "drawing");
    assert.match(sep.phase.note, /only QUEUES/);
    // The test-network warning is emitted once, last.
    assert.deepEqual(sep.warnings.filter((w) => /test network/.test(w)), ["Ethereum Sepolia is a test network: stakes, votes and rewards there have no production value."]);
    assert.match(sep.warnings[sep.warnings.length - 1], /^Ethereum Sepolia is a test network/);
  });

  it("refuses a changed Gnosis implementation and any wiring that does not match the allowlist", async () => {
    const cases = [
      [GNOSIS, { implementation: "0x1111111111111111111111111111111111111111" }, /now runs implementation 0x1111111111111111111111111111111111111111, not the 0x87E1bfEB31Ac4FA857a08471847122ec338F3cF2 .*update the skill first/],
      [GNOSIS, { implementation: null }, /now runs implementation \(none\)/],
      [GNOSIS, { tokenImplementation: "0x2222222222222222222222222222222222222222" }, /stPNK proxy 0xcb3231aBA3b451343e0Fddfc45883c842f223846 now runs implementation 0x2222222222222222222222222222222222222222, not the 0xad17051DBA7d6992DaB13a0989ecB8E3B2aE519B .*update the skill first/],
      [GNOSIS, { tokenImplementation: null }, /stPNK proxy .* now runs implementation \(none\)/],
      [GNOSIS, { pinakion: OTHER }, new RegExp(`KlerosLiquid\\.pinakion\\(\\) is ${OTHER}, not the allowlisted stPNK`)],
      [SEPOLIA, { controller: OTHER }, new RegExp(`PNK 0xA1eE4D32bdBcA69cdb445D66fAA3804aFFa24bFE is controlled by ${OTHER}, not KlerosLiquid`)],
      [SEPOLIA, { code: {} }, /no bytecode at the allowlisted KlerosLiquid/],
    ];
    await Promise.all(cases.map(async ([net, overrides, error]) => {
      for (const command of [["status", "--address", JUROR], ["stake", "--court", "4", "--amount", "7400", "--address", JUROR], ["wrap", "--amount", "1", "--address", JUROR], ["receipt", "--tx", TX(1)]]) {
        const output = expectJson(await cli([...command, "--rpc-url", rpcFor(v1Chain(net, overrides))]), 1);
        assert.equal(output.kind, "input", output.error);
        assert.match(output.error, error);
      }
    }));
  });

  it("an RPC that fails without a verdict is a network error, never 'does not exist'", async () => {
    const chain = v1Chain(GNOSIS);
    const handle = chain.handle;
    chain.handle = (method, params) => {
      if (method === "eth_call") throw new HttpStatus(429, "rate limited");
      return handle(method, params);
    };
    const output = expectJson(await cli(["stake", "--court", "21", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 1);
    assert.equal(output.kind, "network");
    assert.doesNotMatch(output.error, /does not exist/);
  });

  it("stake: an unknown court is refused on both node flavours (revert on Gnosis, INVALID opcode on Sepolia)", async () => {
    const stake = (court, net) => cli(["stake", "--court", court, "--amount", "7400", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(net, { balances: { [JUROR]: 9_000n * E18 } }))]);
    let output = expectJson(await stake("22", GNOSIS), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /court 22 does not exist on Gnosis/);
    output = expectJson(await stake("5", SEPOLIA), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /court 5 does not exist on Ethereum Sepolia/);
  });

  // ---- status ----------------------------------------------------------------
  it("status: balance, stakes per court with parent exposure, and this address's queued changes", async () => {
    const chain = v1Chain(GNOSIS, {
      balances: { [JUROR]: 3_000n * E18 },
      xBalances: { [JUROR]: 5n * E18 },
      jurors: { [JUROR]: { staked: 2_400n * E18, locked: 264n * E18, courts: [21n, 18n], stakes: { 21: 1_200n * E18, 18: 1_200n * E18 } } },
      nextDelayed: 5n, lastDelayed: 7n,
      delayed: { 5: [OTHER, 21n, 1_200n * E18], 6: [JUROR, 20n, 1_500n * E18], 7: [ZERO, 0n, 0n] },
    });
    const output = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.balance.amount, "3000");
    assert.equal(output.stakedTokens.amount, "2400");
    assert.equal(output.lockedTokens.amount, "264");
    assert.equal(output.unstakedBalance.amount, "600");
    assert.equal(output.transferable.amount, "600");
    assert.equal(output.xPnkBalance.amount, "5");
    assert.deepEqual(output.courts.map((c) => [c.id, c.stake.amount, c.alsoCountsIn]), [["21", "1200", ["20", "0"]], ["18", "1200", ["0"]]]);
    assert.deepEqual(output.drawableInCourts, ["0", "18", "20", "21"]);
    assert.deepEqual(output.pendingStakeChanges.mine.map((r) => [r.index, r.courtId, r.stake.amount]), [["6", "20", "1500"]]);
    assert.ok(output.warnings.some((w) => /locked in active disputes/.test(w)));
    assert.ok(output.warnings.some((w) => /queued stake change/.test(w)));
  });

  it("status: a long delayed-stake queue is read newest-first up to a cap and says so", async () => {
    const delayed = {};
    for (let i = 1n; i <= 300n; i += 1n) delayed[String(i)] = [i === 300n ? JUROR : OTHER, 4n, 7_400n * E18];
    const output = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { nextDelayed: 1n, lastDelayed: 300n, delayed }))]), 0);
    assert.equal(output.pendingStakeChanges.queue.truncated, true);
    assert.equal(output.pendingStakeChanges.queue.scannedFrom, "45");
    assert.deepEqual(output.pendingStakeChanges.mine.map((r) => r.index), ["300"]);
    assert.ok(output.warnings.some((w) => /only the newest 256 \(from index 45\) were read/.test(w)));
  });

  it("status: warns that a contract wallet can silently lose fee rewards", async () => {
    const output = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { code: { [getAddress(GNOSIS.kl)]: "0x6080", [getAddress(GNOSIS.token)]: "0x6080", [getAddress(GNOSIS.xPnk)]: "0x6080", [JUROR]: "0x6080" } }))]), 0);
    assert.equal(output.contractWallet, true);
    assert.ok(output.warnings.some((w) => /send\(\) \(2,300 gas\).*Use a plain EOA/.test(w)));
  });

  // ---- stake -----------------------------------------------------------------
  it("stake: prepares setStake(court, new total) in the staking phase, simulates it from the juror, lists the parent exposure", async () => {
    const chain = v1Chain(GNOSIS, { balances: { [JUROR]: 1_500n * E18 } });
    const output = expectJson(await cli(["stake", "--court", "21", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.ok, true);
    assert.equal(output.transaction.to, getAddress(GNOSIS.kl));
    assert.equal(output.transaction.chainId, 100);
    assert.equal(output.transaction.valueWei, "0");
    const decoded = decodeFunctionData({ abi: klAbi, data: output.transaction.data });
    assert.equal(decoded.functionName, "setStake");
    assert.deepEqual(decoded.args, [21n, 1_200n * E18]);
    assert.equal(output.simulation.ok, true);
    assert.equal(output.simulation.estimatedGas, "120000");
    assert.deepEqual(output.exposure.drawableInCourts, ["21", "20", "0"]);
    assert.deepEqual(output.exposure.lockedPerSeat.map((r) => [r.courtId, r.amount.amount]), [["21", "264"], ["20", "264"], ["0", "1200"]]);
    assert.match(output.exposure.note, /also counts in court 20 and court 0/);
    assert.deepEqual([output.court.parent, output.court.voting, output.court.minStake.amount, output.court.lockedPerSeat.amount, output.court.feeForJuror.amount, output.court.feeForJuror.symbol], ["20", "commit-reveal", "1200", "264", "0.75", "xDAI"]);
    // The simulation was an eth_call from the juror to KlerosLiquid with exactly that calldata.
    const sim = chain.requests.find((r) => r.method === "eth_call" && r.params[0].data === output.transaction.data);
    assert.equal(getAddress(sim.params[0].from), JUROR);
    assert.deepEqual(sent(chain), []);
    // F33: a stake in the root court still states the per-seat lock.
    const root = expectJson(await cli(["stake", "--court", "0", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { balances: { [JUROR]: 1_500n * E18 } }))]), 0);
    assert.match(root.exposure.note, /^Court 0 is the root court: .*a seat locks 1200 /);
  });

  it("stake: the PHASE TRAP blocks outside the staking phase unless --allow-queued", async () => {
    const chain = () => v1Chain(GNOSIS, { phase: 2, lastDelayed: 461n, nextDelayed: 462n, balances: { [JUROR]: 1_500n * E18 } });
    let output = expectJson(await cli(["stake", "--court", "21", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain())]), 2);
    assert.equal(output.ok, false);
    assert.equal(output.transaction, null);
    assert.match(output.blocking.join(" "), /PHASE TRAP: KlerosLiquid is in the drawing phase\. setStake will succeed but only QUEUE this change \(delayedSetStakes\[462\]\).*dropped silently if invalid.*--allow-queued/);
    output = expectJson(await cli(["stake", "--court", "21", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain()), "--allow-queued"]), 0);
    assert.equal(output.simulation.effect, "queued (no StakeSet until applied)");
    assert.ok(output.warnings.some((w) => /PHASE TRAP.*Accepted with --allow-queued/.test(w)));
  });

  it("stake: below minStake, above balance and a 5th court block — and outside staking say the queue would drop them silently", async () => {
    const base = { balances: { [JUROR]: 2_000n * E18 } };
    const full = { jurors: { [JUROR]: { staked: 0n, locked: 0n, courts: [18n, 19n, 20n, 0n], stakes: {} } } };
    const cases = [
      [{ ...base }, ["--amount", "1000"], /1000 stPNK is below court 21's minStake 1200 stPNK.*setStake would revert/],
      [{ ...base }, ["--amount", "2500"], /new total stake 2500 stPNK would exceed the balance 2000 stPNK/],
      [{ ...base, ...full }, ["--amount", "1200"], /already stakes in 4 courts \(18, 19, 20, 0\); MAX_STAKE_PATHS is 4/],
      [{ ...base, phase: 1 }, ["--amount", "1000", "--allow-queued"], /below court 21's minStake.*executeDelayedSetStakes drops an invalid change SILENTLY/],
    ];
    await Promise.all(cases.map(async ([overrides, flags, error]) => {
      const output = expectJson(await cli(["stake", "--court", "21", ...flags, "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, overrides))]), 2);
      assert.match(output.blocking.join(" "), error);
      assert.equal(output.transaction, null);
    }));
    // An unknown court reverts in every phase: refused outright.
    const output = expectJson(await cli(["stake", "--court", "30", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { phase: 2 })), "--allow-queued"]), 1);
    assert.match(output.error, /court 30 does not exist on Gnosis/);
  });

  it("stake: a simulation revert blocks; 0 unstakes", async () => {
    const chain = v1Chain(SEPOLIA, { balances: { [JUROR]: 9_000n * E18 }, jurors: { [JUROR]: { staked: 7_400n * E18, locked: 0n, courts: [4n], stakes: { 4: 7_400n * E18 } } } });
    const output = expectJson(await cli(["stake", "--court", "4", "--amount", "0", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.deepEqual(decodeFunctionData({ abi: klAbi, data: output.transaction.data }).args, [4n, 0n]);
    assert.equal(output.stake.newTotal.amount, "0");
    assert.deepEqual(output.exposure.lockedPerSeat.map((r) => [r.courtId, r.amount.amount]), [["4", "3700"], ["0", "0.0000000000000005"]]);
    const reverting = v1Chain(SEPOLIA, { balances: { [JUROR]: 9_000n * E18 } });
    const handle = reverting.handle;
    reverting.handle = (method, params) => {
      if (method === "eth_call" && getAddress(params[0].to) === getAddress(SEPOLIA.kl) && decodeFunctionData({ abi: klAbi, data: params[0].data }).functionName === "setStake") throw revertError("");
      return handle(method, params);
    };
    const blocked = expectJson(await cli(["stake", "--court", "4", "--amount", "7400", "--address", JUROR, "--rpc-url", rpcFor(reverting)]), 2);
    assert.match(blocked.blocking.join(" "), /Simulation of setStake from .* failed/);
  });

  // ---- seats -----------------------------------------------------------------
  function seatsChain(net = GNOSIS, overrides = {}) {
    const hidden = net === GNOSIS ? 21n : 4n;
    const open = net === GNOSIS ? 18n : 0n;
    const c = commitOf(1n, 99_999n);
    return v1Chain(net, {
      disputes: {
        // commit period, hidden: seat 0 uncommitted, seat 2 committed
        1: dispute({ court: hidden, period: 1, lastPeriodChange: NOW - 100n, rounds: [[seat(JUROR), seat(OTHER), seat(JUROR, { commit: c })]] }),
        // vote period, hidden: seat 1 committed (reveal), seat 2 never committed (missed)
        2: dispute({ court: hidden, period: 2, lastPeriodChange: NOW - 500n, rounds: [[seat(OTHER), seat(JUROR, { commit: c }), seat(JUROR)]] }),
        // vote period, open court
        3: dispute({ court: open, period: 2, lastPeriodChange: NOW - 10n, rounds: [[seat(JUROR), seat(OTHER), seat(OTHER)]] }),
        // appealed: round 0 voted, round 1 (current) evidence
        4: dispute({ court: hidden, period: 0, lastPeriodChange: NOW - 10n, rounds: [[seat(JUROR, { commit: c, choice: 1n, voted: true }), seat(OTHER), seat(OTHER)], [seat(OTHER), seat(JUROR), seat(OTHER), seat(OTHER), seat(OTHER), seat(OTHER), seat(OTHER)]] }),
        // execution, never voted
        5: dispute({ court: hidden, period: 4, lastPeriodChange: NOW - 10n, rounds: [[seat(JUROR), seat(OTHER), seat(OTHER)]] }),
      },
      drawLogs: [
        drawLog(JUROR, 1, 0, 0, 999_000), drawLog(OTHER, 1, 0, 1, 999_000), drawLog(JUROR, 1, 0, 2, 999_000),
        drawLog(JUROR, 2, 0, 1, 998_000), drawLog(JUROR, 2, 0, 2, 998_000),
        drawLog(JUROR, 3, 0, 0, 999_500),
        drawLog(JUROR, 4, 0, 0, 900_000), drawLog(JUROR, 4, 1, 1, 999_900),
        drawLog(JUROR, 5, 0, 0, 950_000),
      ],
      ...overrides,
    });
  }

  it("seats: groups Draw logs by dispute and round and derives the action for each seat", async () => {
    const chain = seatsChain();
    const output = expectJson(await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    const byId = Object.fromEntries(output.disputes.map((d) => [d.disputeId, d]));
    assert.deepEqual(Object.keys(byId).sort(), ["1", "2", "3", "4", "5"]);
    // Commit period, hidden court.
    assert.equal(byId[1].actionRequired, "commit");
    assert.deepEqual(byId[1].rounds[0].seats.map((s) => [s.voteId, s.committed, s.action]), [["0", false, "commit"], ["2", true, "wait"]]);
    assert.deepEqual(byId[1].currentRoundVoteIds, ["0", "2"]);
    assert.equal(byId[1].deadline, String(NOW - 100n + 3000n), "deadline = lastPeriodChange + timesPerPeriod[commit] of court 21");
    assert.equal(byId[1].secondsLeft, "2900");
    assert.equal(byId[1].tokensAtStakePerJuror.amount, "264");
    // Vote period, hidden: one to reveal, one missed.
    assert.equal(byId[2].actionRequired, "reveal");
    assert.deepEqual(byId[2].rounds[0].seats.map((s) => [s.voteId, s.action]), [["1", "reveal"], ["2", "missed"]]);
    assert.equal(byId[2].secondsLeft, "100", "court 21 vote period is 600 s");
    // Vote period, open court.
    assert.equal(byId[3].hiddenVotes, false);
    assert.equal(byId[3].actionRequired, "vote");
    // Appeal: the earlier round is reported but not current.
    assert.equal(byId[4].currentRound, "1");
    assert.deepEqual(byId[4].rounds.map((r) => [r.round, r.current, r.seats.map((s) => [s.voteId, s.voted, s.choice, s.action])]), [
      ["0", false, [["0", true, "1", "none"]]],
      ["1", true, [["1", false, null, "wait"]]],
    ]);
    assert.deepEqual(byId[4].currentRoundVoteIds, ["1"]);
    assert.deepEqual(byId[4].missedEarlierRounds, []);
    // Appeal round in evidence: the deadline is only an upper bound (ends once drawing completes).
    assert.equal(byId[4].deadlineIsUpperBound, true);
    assert.equal(byId[4].drawingComplete, true);
    assert.equal(byId[1].deadlineIsUpperBound, false);
    assert.ok(output.warnings.some((w) => /Dispute 4 is in appeal round 1: its evidence period has no minimum time and ends as soon as drawing completes \(drawing is complete.*commit period can open long before the deadline shown/.test(w)));
    // Execution, never voted.
    assert.equal(byId[5].actionRequired, "missed");
    assert.equal(byId[5].deadline, null);
    assert.ok(output.warnings.some((w) => w === "Dispute 5: seat(s) round/vote 0/0 can no longer vote (missed); an unvoted seat is penalised and unstakes the juror when executed. Re-check stakes with status afterwards."), output.warnings.join("\n"));
    // No per-seat lock model: status lockedTokens is the total.
    assert.deepEqual(Object.keys(byId[4]).filter((key) => /lock/i.test(key)), []);
    assert.deepEqual(Object.keys(byId[4].rounds[0]), ["round", "current", "tokensAtStakePerJuror", "seats"]);
    assert.deepEqual(Object.keys(byId[4].rounds[0].seats[0]), ["voteId", "owned", "committed", "voted", "choice", "action"]);
    assert.ok(!chain.requests.some((r) => r.method === "eth_call" && (() => { try { return decodeFunctionData({ abi: klAbi, data: r.params[0].data }).functionName === "getVoteCounter"; } catch { return false; } })()), "getVoteCounter is never read");
    // Most urgent first.
    assert.deepEqual(output.disputes.map((d) => d.actionRequired), ["commit", "reveal", "vote", "wait", "missed"]);
    assert.ok(output.warnings.some((w) => /Dispute 2: seat\(s\) round\/vote 0\/2 can no longer vote/.test(w)));
    assert.equal(output.scanned.fromBlock, String(1_000_000n - 362_880n));
    // Every getLogs filtered on the juror's address (topic1).
    const logCalls = chain.requests.filter((r) => r.method === "eth_getLogs");
    assert.ok(logCalls.length >= 4, "21 days / 100k chunks");
    for (const call of logCalls) assert.equal(call.params[0].topics[1].toLowerCase(), pad(JUROR.toLowerCase(), { size: 32 }));
  });

  it("seats: --dispute filters by topic2 and also reads the current round from state", async () => {
    const chain = seatsChain(SEPOLIA, { drawLogs: [] }); // logs pruned away: state still finds the seats
    const output = expectJson(await cli(["seats", "--address", JUROR, "--dispute", "1", "--rpc-url", rpcFor(chain)]), 0);
    assert.deepEqual(output.disputes.map((d) => [d.disputeId, d.currentRoundVoteIds]), [["1", ["0", "2"]]]);
    assert.equal(output.disputes[0].tokensAtStakePerJuror.amount, "3700");
    for (const call of chain.requests.filter((r) => r.method === "eth_getLogs")) assert.equal(call.params[0].topics[2].toLowerCase(), pad("0x1", { size: 32 }));
    assert.match(output.note, /Current round also read from state/);
  });

  it("seats: halves the chunk when the RPC refuses a range; a pruned range is a network error naming the blocks", async () => {
    const limited = seatsChain(GNOSIS, { maxLogRange: 30_000n });
    const output = expectJson(await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(limited)]), 0);
    assert.equal(output.scanned.chunk, "25000");
    assert.equal(output.disputes.length, 5);
    const pruned = seatsChain(SEPOLIA, { prunedBelow: 995_000n });
    const failure = expectJson(await cli(["seats", "--address", JUROR, "--from-block", "980000", "--rpc-url", rpcFor(pruned)]), 1);
    assert.equal(failure.kind, "network");
    assert.match(failure.error, /no longer serves Draw logs for blocks 980000-989999/);
    const fine = expectJson(await cli(["seats", "--address", JUROR, "--from-block", "995000", "--rpc-url", rpcFor(pruned)]), 0);
    assert.equal(fine.scanned.fromBlock, "995000");
  });

  it("seats: a rate-limited getLogs is a network error, never a range to halve", async () => {
    const chain = seatsChain(GNOSIS);
    const handle = chain.handle;
    chain.handle = (method, params) => {
      if (method === "eth_getLogs") throw new RpcError(-32005, "rate limit exceeded");
      return handle(method, params);
    };
    const failure = expectJson(await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 1);
    assert.equal(failure.kind, "network");
    // viem's transport may retry the same request; the helper must never shrink the range.
    const spans = new Set(chain.requests.filter((r) => r.method === "eth_getLogs").map((r) => BigInt(r.params[0].toBlock) - BigInt(r.params[0].fromBlock) + 1n));
    assert.deepEqual([...spans], [100_000n], "retried with smaller chunks");
  });

  // ---- commit ----------------------------------------------------------------
  const commitChain = (overrides = {}, net = GNOSIS) => v1Chain(net, {
    disputes: { 7: dispute({ court: net === GNOSIS ? 21n : 4n, choices: 2n, period: 1, rounds: [[seat(JUROR), seat(OTHER), seat(JUROR)]] }) },
    ...overrides,
  });

  it("commit: derives the uncommitted seats from chain, hashes keccak256(choice, salt), simulates — never prints the salt", async () => {
    const chain = commitChain();
    const result = await cli(["commit", "--dispute", "7", "--choice", "2", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(chain)]);
    const output = expectJson(result, 0);
    assertNoSalt(result, salt, "commit");
    assert.deepEqual(output.seats.toCommit, ["0", "2"]);
    assert.equal(output.commit, commitOf(2n, salt));
    assert.equal(output.choice, "2");
    const decoded = decodeFunctionData({ abi: klAbi, data: output.transaction.data });
    assert.equal(decoded.functionName, "castCommit");
    assert.deepEqual(decoded.args, [7n, [0n, 2n], commitOf(2n, salt)]);
    assert.equal(output.simulation.ok, true);
    assert.match(output.nextStep, /must be stored durably/);
    assert.deepEqual(sent(chain), []);
  });

  it("commit: wrong period blocks with no transaction; open court, choice out of range and no seat are refused", async () => {
    let output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain({ disputes: { 7: dispute({ period: 2, rounds: [[seat(JUROR)]] }) } }))]), 2);
    assert.match(output.blocking.join(" "), /is in the "vote" period, not "commit"/);
    assert.equal(output.transaction, null);
    output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain({ disputes: { 7: dispute({ period: 1, rounds: [[seat(JUROR, { commit: commitOf(1n, 5n) })]] }) } }))]), 2);
    assert.match(output.blocking.join(" "), /already committed .*a vote ID commits once/);
    output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain({ disputes: { 7: dispute({ court: 18n, period: 2, rounds: [[seat(JUROR)]] }) } }))]), 1);
    assert.match(output.error, /court 18, which uses open votes: there is no commit/);
    output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "3", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain())]), 1);
    assert.match(output.error, /--choice 3 is out of range: dispute 7 has 2 choices/);
    output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", NOBODY, "--rpc-url", rpcFor(commitChain())]), 1);
    assert.match(output.error, /holds no seat in round 0 of dispute 7/);
    output = expectJson(await cli(["commit", "--dispute", "8", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain())]), 1);
    assert.match(output.error, /dispute 8 does not exist on Gnosis/);
    output = expectJson(await cli(["commit", "--dispute", "8", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain({}, SEPOLIA))]), 1);
    assert.match(output.error, /dispute 8 does not exist on Ethereum Sepolia/, "array-based Sepolia answers INVALID opcode");
  });

  it("commit: refuses a salt weak enough to brute-force from the public commit", async () => {
    const weak = tmp("weak-salt.txt");
    fs.writeFileSync(weak, "12345\n", { mode: 0o600 });
    const output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "2", "--salt-file", weak, "--address", JUROR, "--rpc-url", rpcFor(commitChain())]), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /fewer than 64 bits/);
  });

  it("commit: warns when the salt file is readable by others", async () => {
    const loose = tmp("loose-salt.txt");
    fs.writeFileSync(loose, `0x${salt.toString(16)}\n`, { mode: 0o644 });
    fs.chmodSync(loose, 0o644);
    const result = await cli(["commit", "--dispute", "7", "--choice", "2", "--salt-file", loose, "--address", JUROR, "--rpc-url", rpcFor(commitChain())]);
    const output = expectJson(result, 0);
    assert.ok(output.warnings.some((w) => /readable or writable by group\/others \(mode 0644\); run chmod 600/.test(w)));
    assertNoSalt(result, salt, "commit with loose salt file");
  });

  // ---- reveal ----------------------------------------------------------------
  const revealChain = (rounds, overrides = {}) => v1Chain(GNOSIS, { disputes: { 7: dispute({ court: 21n, period: 2, rounds }) }, ...overrides });

  it("reveal: checks each stored commit against keccak256(choice, salt), withholds the calldata, writes it 0600 only to --tx-out", async () => {
    const c = commitOf(1n, salt);
    const chain = revealChain([[seat(JUROR, { commit: c }), seat(OTHER), seat(JUROR, { commit: c })]]);
    let result = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(chain)]);
    let output = expectJson(result, 0);
    assertNoSalt(result, salt, "reveal");
    assert.deepEqual(output.seats.commitMatches, ["0", "2"]);
    assert.equal(output.transaction.data, null);
    assert.equal(output.transaction.decodedArguments.salt, "<withheld>");
    assert.equal(output.transaction.writtenTo, null);
    assert.equal(output.simulation.ok, true);
    // The simulation carried the real salt to the node (as the transaction will).
    const sim = chain.requests.find((r) => r.method === "eth_call" && (() => { try { return decodeFunctionData({ abi: klAbi, data: r.params[0].data }).functionName === "castVote"; } catch { return false; } })());
    assert.deepEqual(decodeFunctionData({ abi: klAbi, data: sim.params[0].data }).args, [7n, [0n, 2n], 1n, salt]);
    // With --tx-out the signable transaction lands in a 0600 file, never on stdout.
    const txOut = tmp("reveal-tx.json");
    result = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(revealChain([[seat(JUROR, { commit: c }), seat(OTHER), seat(JUROR, { commit: c })]])), "--tx-out", txOut]);
    output = expectJson(result, 0);
    assertNoSalt(result, salt, "reveal --tx-out");
    assert.equal(output.transaction.writtenTo, txOut);
    assert.equal(fs.statSync(txOut).mode & 0o777, 0o600);
    const file = JSON.parse(fs.readFileSync(txOut, "utf8"));
    assert.equal(file.chainId, 100);
    assert.equal(getAddress(file.to), getAddress(GNOSIS.kl));
    assert.deepEqual(decodeFunctionData({ abi: klAbi, data: file.data }).args, [7n, [0n, 2n], 1n, salt]);
    // Never overwritten.
    const again = expectJson(await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(revealChain([[seat(JUROR, { commit: c })]])), "--tx-out", txOut]), 1);
    assert.match(again.error, /already exists \(never overwritten\)/);
  });

  it("reveal: a commit mismatch blocks with a clear message and never shows the salt; wrong period blocks", async () => {
    const committedTwo = revealChain([[seat(JUROR, { commit: commitOf(2n, salt) }), seat(OTHER), seat(OTHER)]]);
    let result = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(committedTwo), "--tx-out", tmp("never.json")]);
    let output = expectJson(result, 2);
    assertNoSalt(result, salt, "reveal mismatch");
    assert.match(output.blocking.join(" "), /COMMIT MISMATCH: the stored commit of vote ID\(s\) 0 is not keccak256\(choice 1, salt from .*castVote would revert/);
    assert.equal(output.transaction, null);
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith("never.json")), "nothing written when blocked");
    // A different salt file of the same choice mismatches too.
    const otherSalt = tmp("other-salt.txt");
    fs.writeFileSync(otherSalt, `0x${"7".repeat(64)}\n`, { mode: 0o600 });
    output = expectJson(await cli(["reveal", "--dispute", "7", "--choice", "2", "--salt-file", otherSalt, "--address", JUROR, "--rpc-url", rpcFor(committedTwo)]), 2);
    assert.match(output.blocking.join(" "), /COMMIT MISMATCH/);
    // Commit period: too early.
    result = await cli(["reveal", "--dispute", "7", "--choice", "2", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { disputes: { 7: dispute({ court: 21n, period: 1, rounds: [[seat(JUROR, { commit: commitOf(2n, salt) })]] }) } }))]);
    output = expectJson(result, 2);
    assert.match(output.blocking.join(" "), /is in the "commit" period, not "vote".*Reveal once the vote period opens/);
    assertNoSalt(result, salt, "reveal early");
    // Never committed: missed.
    output = expectJson(await cli(["reveal", "--dispute", "7", "--choice", "2", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(revealChain([[seat(JUROR)]]))]), 2);
    assert.match(output.blocking.join(" "), /was committed, so none can be revealed \(missed\)/);
  });

  // ---- vote (open courts) ----------------------------------------------------
  it("vote: open courts only, vote period, salt 0", async () => {
    const chain = v1Chain(GNOSIS, { disputes: { 9: dispute({ court: 18n, period: 2, choices: 2n, rounds: [[seat(OTHER), seat(JUROR), seat(OTHER)]] }) } });
    const output = expectJson(await cli(["vote", "--dispute", "9", "--choice", "0", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.deepEqual(decodeFunctionData({ abi: klAbi, data: output.transaction.data }).args, [9n, [1n], 0n, 0n]);
    assert.equal(output.simulation.ok, true);
    let refused = expectJson(await cli(["vote", "--dispute", "7", "--choice", "1", "--address", JUROR, "--rpc-url", rpcFor(commitChain())]), 1);
    assert.match(refused.error, /uses hidden votes: commit \(commit period\) then reveal/);
    refused = expectJson(await cli(["vote", "--dispute", "9", "--choice", "1", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { disputes: { 9: dispute({ court: 18n, period: 3, rounds: [[seat(JUROR)]] }) } }))]), 2);
    assert.match(refused.blocking.join(" "), /is in the "appeal" period, not "vote"/);
  });

  // ---- justify (off-chain) ---------------------------------------------------
  // Deterministic TEST-ONLY keys (keccak256 of fixed strings); they hold nothing on any chain.
  const testSigner = (label = "juror") => privateKeyToAccount(keccak256(stringToHex(`kleros-v1-juror ${label} test key: never fund`)));
  const API = "https://kleros-api.netlify.app/.netlify/functions";
  /// Hidden-vote court 21, vote period: seats 0 and 2 committed, 1 someone else's, 3 never committed, 4 already voted.
  const justifyChain = (juror, over = {}) => v1Chain(GNOSIS, {
    disputes: { 7: dispute({ court: 21n, period: 2, rounds: [[seat(juror, { commit: commitOf(1n, 5n) }), seat(OTHER), seat(juror, { commit: commitOf(1n, 5n) }), seat(juror), seat(juror, { commit: commitOf(2n, 6n), choice: 2n, voted: true })]], ...over }) },
  });
  const textFile = (content) => {
    const file = tmp("justification.txt");
    fs.writeFileSync(file, content);
    return file;
  };
  const TEXT = 'The policy requires delivery "by Friday".\nIt arrived on Monday.';

  it("justify: the Court interface's object for the seats that can still vote, the exact message to sign, a checksummed account — and nothing posted", async () => {
    const signer = testSigner();
    const chain = justifyChain(signer.address);
    const seen = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => { seen.push(String(input?.url ?? input)); return realFetch(input, init); };
    let result;
    try {
      // A lowercase --address: the body must still carry the checksummed address (a lowercase one is refused).
      result = await cli(["justify", "--dispute", "7", "--text-file", textFile(`${TEXT}\n`), "--address", signer.address.toLowerCase(), "--rpc-url", rpcFor(chain)]);
    } finally {
      globalThis.fetch = realFetch;
    }
    const output = expectJson(result, 0);
    assert.equal(output.kind, "kleros-v1-juror-justify");
    assert.deepEqual(output.seats.toJustify, ["0", "2"], "default: committed, unvoted seats of the current round");
    assert.deepEqual(output.justification, { appeal: 0, disputeID: "7", justification: TEXT, voteIDs: ["0", "2"] });
    assert.deepEqual(Object.keys(output.justification), ["appeal", "disputeID", "justification", "voteIDs"]);
    const message = `{"appeal":0,"disputeID":"7","justification":${JSON.stringify(TEXT)},"voteIDs":["0","2"]}`;
    assert.equal(output.signing.message, message);
    assert.equal(output.signing.messageHex, stringToHex(message));
    assert.equal(output.signing.signer, signer.address);
    const registration = `Sign this to confirm derived account address ${signer.address}. This will be used to provide justifications.`;
    assert.deepEqual(output.signing.registration, { message: registration, messageHex: stringToHex(registration) });
    assert.equal(output.request.url, `${API}/put-justification`);
    assert.deepEqual(output.request.body, { account: signer.address, chainId: 100, derived: signer.address, derivedSignature: null, justification: output.justification, signature: null });
    assert.notEqual(output.request.body.account, signer.address.toLowerCase(), "checksummed, not as typed");
    assert.equal(output.readBack, `${API}/get-justifications?chainId=100&disputeId=7&round=0`);
    assert.equal(output.curl, null);
    assert.equal(output.writtenTo, null);
    assert.match(output.nextStep, /Show the user the exact text and get approval/);
    assert.ok(seen.length > 0 && seen.every((url) => url.startsWith("http://127.0.0.1:")), `only the stub RPC was contacted: ${seen.join(", ")}`);
    assert.deepEqual(sent(chain), []);
    // Explicit --vote-ids select a subset; an open-vote court's default is every unvoted seat.
    let picked = expectJson(await cli(["justify", "--dispute", "7", "--text-file", textFile(TEXT), "--address", signer.address, "--rpc-url", rpcFor(justifyChain(signer.address)), "--vote-ids", "2"]), 0);
    assert.deepEqual(picked.justification.voteIDs, ["2"]);
    const open = v1Chain(GNOSIS, { disputes: { 9: dispute({ court: 18n, period: 2, rounds: [[seat(OTHER), seat(signer.address), seat(signer.address, { choice: 1n, voted: true }), seat(signer.address)]] }) } });
    picked = expectJson(await cli(["justify", "--dispute", "9", "--text-file", textFile(TEXT), "--address", signer.address, "--rpc-url", rpcFor(open)]), 0);
    assert.deepEqual(picked.justification.voteIDs, ["1", "3"]);
  });

  /// A local stand-in for the acceptance rules in references/justification.md (not the
  /// service's code): a registration in the body must be signed by `account`; the account
  /// needs a registered signer (`signers` holds earlier registrations); the justification
  /// must be signed by `account` or that signer; every vote ID must be an unvoted seat of
  /// `account`.
  const serviceVerdict = async (raw, chain, signers = new Map()) => {
    try {
      const { account, signature, derived, derivedSignature, justification } = JSON.parse(raw);
      if (derived && derivedSignature) {
        const owner = await recoverMessageAddress({ message: `Sign this to confirm derived account address ${derived}. This will be used to provide justifications.`, signature: derivedSignature });
        if (owner !== account) throw new Error("refused: registration signature");
        signers.set(account, derived);
      }
      const recovered = await recoverMessageAddress({ message: JSON.stringify(justification), signature });
      if (!signers.has(account)) throw new Error("no registered signer for the account");
      if (recovered !== account && recovered !== signers.get(account)) throw new Error("refused: signer");
      const client = viem.createPublicClient({ transport: viem.http(rpcFor(chain)) });
      for (const voteId of justification.voteIDs) {
        const [voter, , , voted] = await client.readContract({ address: GNOSIS.kl, abi: klAbi, functionName: "getVote", args: [BigInt(justification.disputeID), BigInt(justification.appeal), BigInt(voteId)] });
        if (voter !== account || voted) throw new Error("refused: vote IDs");
      }
      return 200;
    } catch (error) {
      return error.message;
    }
  };

  it("justify: verifies both signatures, writes a body the service accepts once (never overwritten) and prints the curl and GET", async () => {
    const signer = testSigner();
    const text = textFile(`${TEXT}\n`);
    const chain = justifyChain(signer.address);
    const first = expectJson(await cli(["justify", "--dispute", "7", "--text-file", text, "--address", signer.address.toLowerCase(), "--rpc-url", rpcFor(chain)]), 0);
    const signature = await signer.signMessage({ message: first.signing.message });
    const registrationSignature = await signer.signMessage({ message: first.signing.registration.message });
    const out = tmp("justification-body.json");
    const args = ["justify", "--dispute", "7", "--text-file", text, "--address", signer.address.toLowerCase(), "--rpc-url", rpcFor(chain), "--signature", signature, "--registration-signature", registrationSignature];
    // Without --out: verified, but no file and no curl yet.
    let output = expectJson(await cli(args), 0);
    assert.equal(output.signature.recovered, signer.address);
    assert.equal(output.registrationSignature.recovered, signer.address);
    assert.equal(output.request.body.signature, signature);
    assert.equal(output.request.body.derivedSignature, registrationSignature);
    assert.equal(output.curl, null);
    assert.match(output.nextStep, /Re-run with --out <new file>/);
    output = expectJson(await cli([...args, "--out", out]), 0);
    for (const name of ["signature", "registration-signature"]) assert.ok(output.checks.some((check) => check.name === name && check.status === "ok"), name);
    assert.equal(output.writtenTo, out);
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    assert.equal(output.curl, `curl -sS -X POST -H 'Content-Type: application/json' --data-binary @'${out}' ${API}/put-justification`);
    assert.equal(output.readBack, `${API}/get-justifications?chainId=100&disputeId=7&round=0`);
    // The file's exact bytes (curl --data-binary) through that stand-in.
    const raw = fs.readFileSync(out, "utf8");
    const body = JSON.parse(raw);
    assert.deepEqual(Object.keys(body), ["account", "chainId", "derived", "derivedSignature", "justification", "signature"]);
    assert.equal(body.account, signer.address);
    assert.equal(body.derived, signer.address);
    assert.equal(await serviceVerdict(raw, chain), 200, "an account that never registered a signer");
    assert.equal(await serviceVerdict(raw, chain, new Map([[signer.address, testSigner("court-interface derived").address]])), 200, "an account with a Court-interface derived key");
    const { derived, derivedSignature, ...bare } = body;
    assert.equal(await serviceVerdict(JSON.stringify(bare), chain), "no registered signer for the account", "without the registration fields a fresh account is refused");
    const again = expectJson(await cli([...args, "--out", out]), 1);
    assert.match(again.error, /already exists \(never overwritten\)/);
    const human = await cli([...args, "--human"]);
    assert.equal(human.code, 0, human.out);
    assert.match(human.stdout, /TEXT — public as soon as it is posted/);
    assert.match(human.stdout, /\| It arrived on Monday\./);
    assert.ok(human.stdout.includes(first.signing.registration.message));
    assert.match(human.stdout, /Signature: recovers to .* — verified/);
    assert.match(human.stdout, /Registration signature: recovers to .* — verified/);
    assert.deepEqual(sent(chain), []);
  });

  it("justify: a signature by another key, or over other text, is blocked and nothing is written", async () => {
    const signer = testSigner();
    const text = textFile(TEXT);
    const { signing } = expectJson(await cli(["justify", "--dispute", "7", "--text-file", text, "--address", signer.address, "--rpc-url", rpcFor(justifyChain(signer.address))]), 0);
    const intruder = testSigner("other");
    const good = { signature: await signer.signMessage({ message: signing.message }), registration: await signer.signMessage({ message: signing.registration.message }) };
    const cases = [
      ["--signature", await intruder.signMessage({ message: signing.message }), good.registration],
      ["--signature", await signer.signMessage({ message: signing.message.replace("Monday", "Friday") }), good.registration],
      ["--registration-signature", good.signature, await intruder.signMessage({ message: signing.registration.message })],
      ["--registration-signature", good.signature, good.signature],
    ];
    for (const [flag, signature, registration] of cases) {
      const out = tmp("never-body.json");
      const output = expectJson(await cli(["justify", "--dispute", "7", "--text-file", text, "--address", signer.address, "--rpc-url", rpcFor(justifyChain(signer.address)), "--signature", signature, "--registration-signature", registration, "--out", out]), 2);
      assert.match(output.blocking.join(" "), new RegExp(`${flag} does not recover to ${signer.address} for (this exact justification message|the registration message) \\(it recovers to 0x`));
      assert.equal(output.justification, null);
      assert.equal(output.signing, null);
      assert.equal(output.request, null);
      assert.ok(!fs.existsSync(out), "nothing written when blocked");
      // F25: --human never calls a signature that does not recover to the juror "verified".
      const human = await cli(["justify", "--dispute", "7", "--text-file", text, "--address", signer.address, "--rpc-url", rpcFor(justifyChain(signer.address)), "--signature", signature, "--registration-signature", registration, "--human"]);
      assert.equal(human.code, 2, human.out);
      assert.doesNotMatch(human.stdout, new RegExp(`${flag === "--signature" ? "^Signature" : "^Registration signature"}: recovers to .* — verified`, "m"));
      assert.match(human.stdout, /recovers to 0x[0-9a-fA-F]{40} — DOES NOT MATCH the juror address/);
    }
  });

  it("justify: refuses the commit period (the choice would be public before the reveal), voted, missed and foreign seats, and a contract wallet", async () => {
    const signer = testSigner();
    const run = (chain, extra = []) => cli(["justify", "--dispute", "7", "--text-file", textFile(TEXT), "--address", signer.address, "--rpc-url", rpcFor(chain), ...extra]);
    let output = expectJson(await run(justifyChain(signer.address, { period: 1, rounds: [[seat(signer.address, { commit: commitOf(1n, 5n) })]] })), 2);
    assert.match(output.blocking.join(" "), /is in the commit period: a justification is public as soon as it is posted, so it would expose the choice before the reveal/);
    assert.equal(output.justification, null);
    output = expectJson(await run(justifyChain(signer.address, { period: 3 })), 2);
    assert.match(output.blocking.join(" "), /"appeal" period, not "vote": voting is over/);
    output = expectJson(await run(justifyChain(signer.address), ["--vote-ids", "0,4"]), 2);
    assert.match(output.blocking.join(" "), /Vote ID\(s\) 4 already voted\. A justification must be posted before castVote/);
    output = expectJson(await run(justifyChain(signer.address), ["--vote-ids", "3"]), 2);
    assert.match(output.blocking.join(" "), /Vote ID\(s\) 3 were never committed/);
    output = expectJson(await run(justifyChain(signer.address, { rounds: [[seat(signer.address, { commit: commitOf(1n, 5n), choice: 1n, voted: true })]] })), 2);
    assert.match(output.blocking.join(" "), /Every seat of .* has already voted/);
    output = expectJson(await run(justifyChain(signer.address), ["--vote-ids", "1"]), 1);
    assert.match(output.error, /--vote-ids 1: not seats of .* in round 0 of dispute 7 \(its seats there: 0, 2, 3, 4\)/);
    output = expectJson(await cli(["justify", "--dispute", "7", "--text-file", textFile(TEXT), "--address", NOBODY, "--rpc-url", rpcFor(justifyChain(signer.address))]), 1);
    assert.match(output.error, /holds no seat in round 0 of dispute 7/);
    const wallet = justifyChain(signer.address);
    wallet.state.code[signer.address] = "0x6080";
    output = expectJson(await run(wallet), 2);
    assert.match(output.blocking.join(" "), /has contract code\. The service accepts only an EIP-191 personal_sign signature/);
  });

  // ---- receipt ---------------------------------------------------------------
  it("receipt: setStake applied (StakeSet) or queued (no event, found in the delayed queue)", async () => {
    const chain = v1Chain(GNOSIS, { nextDelayed: 462n, lastDelayed: 462n, delayed: { 462: [JUROR, 20n, 1_300n * E18] } });
    const applied = TX(1);
    mined(chain, applied, {
      to: GNOSIS.kl,
      input: encodeFunctionData({ abi: klAbi, functionName: "setStake", args: [21n, 1_200n * E18] }),
      logs: [{ address: GNOSIS.kl, topics: encodeEventTopics({ abi: klAbi, eventName: "StakeSet", args: { _address: JUROR } }), data: encodeAbiParameters(parseAbiParameters("uint256, uint128, uint256"), [21n, 1_200n * E18, 1_200n * E18]) }],
    });
    const queued = TX(2);
    mined(chain, queued, { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "setStake", args: [20n, 1_300n * E18] }) });
    const rpc = rpcFor(chain);
    let output = expectJson(await cli(["receipt", "--tx", applied, "--rpc-url", rpc]), 0);
    assert.equal(output.effect.stakeStatus, "applied");
    assert.deepEqual(output.effect.stakeSet.map((e) => [e.courtId, e.stake.amount, e.newTotalStake.amount]), [["21", "1200", "1200"]]);
    output = expectJson(await cli(["receipt", "--tx", queued, "--rpc-url", rpc]), 0);
    assert.equal(output.effect.stakeStatus, "queued");
    assert.deepEqual(output.effect.queued, { index: "462" });
    assert.ok(output.warnings.some((w) => /QUEUED as delayedSetStakes\[462\]/.test(w)));
  });

  it("receipt: castCommit / castVote are read back with getVote, and the salt in the transaction input is never printed", async () => {
    const c = commitOf(1n, salt);
    const chain = v1Chain(GNOSIS, { disputes: { 7: dispute({ court: 21n, period: 2, rounds: [[seat(JUROR, { commit: c, choice: 1n, voted: true }), seat(OTHER), seat(JUROR, { commit: c, choice: 1n, voted: true })]] }) } });
    const commitTx = TX(3);
    mined(chain, commitTx, { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "castCommit", args: [7n, [0n, 2n], c] }) });
    const voteTx = TX(4);
    mined(chain, voteTx, { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "castVote", args: [7n, [0n, 2n], 1n, salt] }) });
    let result = await cli(["receipt", "--tx", commitTx, "--rpc-url", rpcFor(chain)]);
    let output = expectJson(result, 0);
    assert.equal(output.effect.round, "0");
    assert.deepEqual(output.effect.seats.map((s) => [s.voteId, s.committed, s.matchesTransaction]), [["0", true, true], ["2", true, true]]);
    for (const human of [false, true]) {
      result = await cli(["receipt", "--tx", voteTx, "--rpc-url", rpcFor(chain), ...(human ? ["--human"] : [])]);
      assert.equal(result.code, 0, result.out);
      assertNoSalt(result, salt, `receipt castVote${human ? " --human" : ""}`);
    }
    output = expectJson(await cli(["receipt", "--tx", voteTx, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.effect.salt, "<withheld>");
    assert.deepEqual(output.effect.seats.map((s) => [s.voteId, s.voted, s.choice, s.matchesTransaction]), [["0", true, "1", true], ["2", true, "1", true]]);
  });

  // Vote IDs restart every round: a receipt reads the round from getDispute at the block before the transaction's.
  const APPEALED_AT = 950_000n; // the round-1 appeal; round-0 transactions are mined below it
  const roundZeroOnly = (d) => ({ ...d, period: 2, rounds: d.rounds.slice(0, 1) });

  it("receipt: when an appeal gives the juror the same vote IDs again, a round-0 call is read back in round 0", async () => {
    const c0 = commitOf(1n, salt);
    const c1 = commitOf(2n, 777_777_777_777_777_777_777n);
    const others = (n) => Array.from({ length: n }, () => seat(OTHER));
    const appealed = dispute({ court: 21n, period: 1, rounds: [
      [seat(JUROR, { commit: c0, choice: 1n, voted: true }), seat(OTHER, { voted: true, choice: 1n }), seat(JUROR, { commit: c0, choice: 1n, voted: true })],
      [seat(JUROR, { commit: c1 }), seat(OTHER), seat(JUROR, { commit: c1 }), ...others(4)],
    ] });
    const chain = v1Chain(GNOSIS, { disputes: { 7: appealed }, history: [{ before: APPEALED_AT, disputes: { 7: roundZeroOnly(appealed) } }] });
    const call = (functionName, args, block) => ({ to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName, args }), block });
    mined(chain, TX(51), call("castCommit", [7n, [0n, 2n], c0], 900_000n));
    mined(chain, TX(52), call("castVote", [7n, [0n, 2n], 1n, salt], 910_000n));
    mined(chain, TX(53), call("castCommit", [7n, [0n, 2n], c1], 960_000n));
    mined(chain, TX(54), call("castVote", [7n, [0n, 2n], 2n, salt], 970_000n));
    const rpc = rpcFor(chain);
    let result = await cli(["receipt", "--tx", TX(52), "--rpc-url", rpc]);
    let output = expectJson(result, 0);
    assertNoSalt(result, salt, "round-0 castVote receipt");
    assert.equal(output.effect.round, "0");
    assert.equal(output.effect.roundExact, true);
    assert.deepEqual(output.effect.seats.map((s) => [s.voteId, s.voted, s.choice, s.matchesTransaction]), [["0", true, "1", true], ["2", true, "1", true]]);
    assert.ok(chain.requests.some((r) => r.method === "eth_call" && r.params[1] === hex(909_999n)), "getDispute is read at the block before the transaction's");
    output = expectJson(await cli(["receipt", "--tx", TX(51), "--rpc-url", rpc]), 0);
    assert.equal(output.effect.round, "0");
    output = expectJson(await cli(["receipt", "--tx", TX(53), "--rpc-url", rpc]), 0);
    assert.equal(output.effect.round, "1");
    // The round it ran in does not reflect the call: reported there, and the receipt blocks.
    output = expectJson(await cli(["receipt", "--tx", TX(54), "--rpc-url", rpc]), 2);
    assert.equal(output.effect.round, "1");
    assert.match(output.blocking.join(" "), /vote IDs 0, 2 in round 1 does not reflect this castVote/);
    // The same choice revealed again in round 1 (with that round's own salt): each reveal is read back in its own round.
    const salt1 = 777_777_777_777_777_777_777n;
    const voted = dispute({ court: 21n, period: 2, rounds: [
      appealed.rounds[0],
      [seat(JUROR, { commit: commitOf(1n, salt1), choice: 1n, voted: true }), seat(OTHER), seat(JUROR, { commit: commitOf(1n, salt1), choice: 1n, voted: true }), ...others(4)],
    ] });
    const again = v1Chain(GNOSIS, { disputes: { 7: voted }, history: [{ before: APPEALED_AT, disputes: { 7: roundZeroOnly(voted) } }] });
    mined(again, TX(52), call("castVote", [7n, [0n, 2n], 1n, salt], 910_000n));
    mined(again, TX(55), call("castVote", [7n, [0n, 2n], 1n, salt1], 970_000n));
    output = expectJson(await cli(["receipt", "--tx", TX(52), "--rpc-url", rpcFor(again)]), 0);
    assert.equal(output.effect.round, "0");
    output = expectJson(await cli(["receipt", "--tx", TX(55), "--rpc-url", rpcFor(again)]), 0);
    assert.equal(output.effect.round, "1");
  });

  it("receipt: in an open-vote court whose two rounds hold the same vote and choice, each castVote is read back in the round it ran in", async () => {
    const both = dispute({ court: 18n, period: 2, rounds: [[seat(JUROR, { choice: 1n, voted: true }), seat(OTHER)], [seat(JUROR, { choice: 1n, voted: true }), seat(OTHER), seat(OTHER)]] });
    const build = (extra = {}) => {
      const chain = v1Chain(GNOSIS, { disputes: { 7: both }, history: [{ before: APPEALED_AT, disputes: { 7: roundZeroOnly(both) } }], ...extra });
      const input = encodeFunctionData({ abi: klAbi, functionName: "castVote", args: [7n, [0n], 1n, 0n] });
      mined(chain, TX(61), { to: GNOSIS.kl, input, block: 910_000n });
      mined(chain, TX(62), { to: GNOSIS.kl, input, block: 970_000n });
      return rpcFor(chain);
    };
    let rpc = build();
    let output = expectJson(await cli(["receipt", "--tx", TX(61), "--rpc-url", rpc]), 0);
    assert.deepEqual([output.effect.round, output.effect.roundExact], ["0", true]);
    output = expectJson(await cli(["receipt", "--tx", TX(62), "--rpc-url", rpc]), 0);
    assert.deepEqual([output.effect.round, output.effect.roundExact], ["1", true]);
    // An RPC that no longer serves the state before the transaction: the round is inferred, and says so.
    rpc = build({ statePrunedBelow: 980_000n });
    output = expectJson(await cli(["receipt", "--tx", TX(61), "--rpc-url", rpc]), 0);
    assert.deepEqual([output.effect.round, output.effect.roundExact], ["1", false]);
    assert.ok(output.warnings.some((w) => /state at block 909999 could not be read \(.*pruned history unavailable.*\), so the round this castVote ran in was inferred/.test(w)), output.warnings.join("\n"));
  });

  it("receipt: a castVote that succeeded in round 0 is confirmed there; an appeal round holding the same vote ID unvoted is only a warning", async () => {
    // Open-vote court 18: round 0 voted 1; the appeal round 1 gives the juror vote ID 0 again, still unvoted.
    const appealed = dispute({ court: 18n, period: 2, rounds: [[seat(JUROR, { choice: 1n, voted: true }), seat(OTHER)], [seat(JUROR), seat(OTHER), seat(OTHER)]] });
    // A direct castVote that succeeded changed the round it ran in: the round-0 vote is confirmed, and the newer round is only a warning.
    const direct = (extra = {}) => {
      const chain = v1Chain(GNOSIS, { disputes: { 7: appealed }, history: [{ before: APPEALED_AT, disputes: { 7: roundZeroOnly(appealed) } }], ...extra });
      mined(chain, TX(66), { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "castVote", args: [7n, [0n], 1n, 0n] }), block: 910_000n });
      return rpcFor(chain);
    };
    // The round-1 seat is still due.
    const seats = expectJson(await cli(["seats", "--address", JUROR, "--dispute", "7", "--rpc-url", direct()]), 0);
    assert.equal(seats.disputes[0].actionRequired, "vote");
    let output = expectJson(await cli(["receipt", "--tx", TX(66), "--rpc-url", direct()]), 0);
    assert.deepEqual([output.effect.round, output.effect.roundExact], ["0", true]);
    output = expectJson(await cli(["receipt", "--tx", TX(66), "--rpc-url", direct({ statePrunedBelow: 980_000n })]), 0);
    assert.deepEqual([output.effect.round, output.effect.roundExact, output.blocking], ["0", false, []]);
    assert.ok(output.warnings.some((w) => new RegExp(`^Vote IDs 0 are also ${JUROR}'s in the newer round 1 \\(round 1 is the current round\\), whose state does not reflect this castVote\\. A direct call that succeeds changes the round it runs in, so this one ran in an earlier round: run seats --dispute 7 and act on its actionRequired\\.$`).test(w)), output.warnings.join("\n"));
  });

  it("receipt: a castCommit / castVote that names no vote ID, or vote IDs the juror did not own in the round it ran in, is never confirmed", async () => {
    const c = commitOf(1n, salt);
    const chain = v1Chain(GNOSIS, { disputes: { 7: dispute({ court: 21n, period: 1, rounds: [[seat(JUROR, { commit: c }), seat(OTHER)]] }) } });
    mined(chain, TX(64), { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "castCommit", args: [7n, [], c] }) });
    mined(chain, TX(65), { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "castCommit", args: [7n, [1n], c] }) });
    const rpc = rpcFor(chain);
    let output = expectJson(await cli(["receipt", "--tx", TX(64), "--rpc-url", rpc]), 2);
    assert.deepEqual(output.blocking, ["This castCommit lists no vote ID: it changed no seat."]);
    output = expectJson(await cli(["receipt", "--tx", TX(65), "--rpc-url", rpc]), 2);
    assert.equal(output.effect.round, "0");
    assert.match(output.blocking.join(" "), new RegExp(`${JUROR} does not own vote IDs 1 in round 0 of dispute 7, the round this castCommit acted on \\(the last one at block 989999\\): it changed none of them`));
  });

  it("receipt: a reverted transaction and a non-juror transaction block", async () => {
    const chain = v1Chain(GNOSIS);
    mined(chain, TX(5), { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "setStake", args: [21n, 1n] }), status: "0x0" });
    mined(chain, TX(6), { to: GNOSIS.kl, input: encodeFunctionData({ abi: klAbi, functionName: "passPeriod", args: [7n] }) });
    const rpc = rpcFor(chain);
    let output = expectJson(await cli(["receipt", "--tx", TX(5), "--rpc-url", rpc]), 2);
    assert.match(output.blocking.join(" "), /REVERTED/);
    output = expectJson(await cli(["receipt", "--tx", TX(6), "--rpc-url", rpc]), 2);
    assert.match(output.blocking.join(" "), /KlerosLiquid\.passPeriod, which is not a juror transaction/);
    output = expectJson(await cli(["receipt", "--tx", TX(8), "--rpc-url", rpc]), 1);
    assert.match(output.error, /is not known to this Gnosis RPC/);
  });

  // ---- wrap / faucet -----------------------------------------------------------
  it("wrap (Gnosis): xPNK.approve(stPNK) then stPNK.deposit; deposit is simulated only once the allowance exists", async () => {
    let chain = v1Chain(GNOSIS, { xBalances: { [JUROR]: 1_500n * E18 } });
    let output = expectJson(await cli(["wrap", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.approveNeeded, true);
    assert.deepEqual(output.transactions.map((t) => [t.step, getAddress(t.to), t.functionName]), [[1, getAddress(GNOSIS.xPnk), "approve"], [2, getAddress(GNOSIS.token), "deposit"]]);
    assert.deepEqual(decodeFunctionData({ abi: tokenAbi, data: output.transactions[0].data }).args, [getAddress(GNOSIS.token), 1_200n * E18]);
    assert.deepEqual(decodeFunctionData({ abi: tokenAbi, data: output.transactions[1].data }).args, [1_200n * E18]);
    assert.equal(output.simulation.approve.ok, true);
    assert.equal(output.simulation.deposit.ok, null);
    chain = v1Chain(GNOSIS, { xBalances: { [JUROR]: 1_500n * E18 }, allowances: { [JUROR]: 1_200n * E18 } });
    output = expectJson(await cli(["wrap", "--amount", "1200", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    assert.equal(output.approveNeeded, false);
    assert.deepEqual(output.transactions.map((t) => t.functionName), ["deposit"]);
    assert.equal(output.simulation.deposit.ok, true);
    output = expectJson(await cli(["wrap", "--amount", "2000", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 2);
    assert.match(output.blocking.join(" "), /holds 1500 xPNK, less than 2000/);
    output = expectJson(await cli(["wrap", "--amount", "1", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(SEPOLIA))]), 1);
    assert.match(output.error, /wrap is Gnosis-only/);
  });

  it("faucet (Sepolia): request() once per address", async () => {
    let output = expectJson(await cli(["faucet", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(SEPOLIA))]), 0);
    assert.equal(getAddress(output.transaction.to), getAddress(SEPOLIA.faucet));
    assert.equal(decodeFunctionData({ abi: faucetAbi, data: output.transaction.data }).functionName, "request");
    assert.equal(output.faucet.payout.amount, "10000");
    assert.equal(output.faucet.oncePerAddress, true);
    assert.equal(output.simulation.ok, true);
    // Like every other transaction the helper prepares, the faucet request needs its own approval.
    assert.match(output.nextStep, /^Review\. A separate explicit approval is required before signing\./);
    assert.match(output.nextStep, /receipt --tx <hash> and status/);
    output = expectJson(await cli(["faucet", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(SEPOLIA, { withdrew: { [JUROR]: true } }))]), 2);
    assert.match(output.nextStep, /^BLOCKED: do not sign/);
    assert.match(output.blocking.join(" "), /already used the faucet; it pays once per address/);
    output = expectJson(await cli(["faucet", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS))]), 1);
    assert.match(output.error, /faucet is Ethereum Sepolia-only/);
  });

  // ---- seats: rounds and appeal timing ---------------------------------------
  it("seats: actionRequired covers the current round only; an earlier missed seat is reported apart", async () => {
    const c = commitOf(1n, 99_999n);
    const others = (n) => Array.from({ length: n }, () => seat(OTHER));
    const chain = v1Chain(GNOSIS, {
      disputes: {
        // missed round 0, redrawn in round 1 (current), commit period
        11: dispute({ court: 21n, period: 1, rounds: [[seat(JUROR), ...others(2)], [seat(OTHER), seat(JUROR), ...others(5)]] }),
        // missed round 0, round 1 already committed: waiting for the vote period
        12: dispute({ court: 21n, period: 1, rounds: [[seat(JUROR), ...others(2)], [seat(JUROR, { commit: c }), ...others(6)]] }),
      },
      drawLogs: [drawLog(JUROR, 11, 0, 0, 990_000), drawLog(JUROR, 11, 1, 1, 999_000), drawLog(JUROR, 12, 0, 0, 990_000), drawLog(JUROR, 12, 1, 0, 999_000)],
    });
    const output = expectJson(await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(chain)]), 0);
    const byId = Object.fromEntries(output.disputes.map((d) => [d.disputeId, d]));
    assert.equal(byId[11].actionRequired, "commit", "a current-round commit is never hidden by an earlier miss");
    assert.deepEqual(byId[11].missedEarlierRounds, ["0/0"]);
    assert.deepEqual(byId[11].currentRoundVoteIds, ["1"]);
    assert.equal(byId[12].actionRequired, "wait");
    assert.deepEqual(byId[12].missedEarlierRounds, ["0/0"]);
    assert.ok(output.warnings.some((w) => /Dispute 11: seat\(s\) round\/vote 0\/0 of earlier round\(s\) were not voted \(missed\).*does not change actionRequired \(commit\)/.test(w)));
    assert.ok(!output.warnings.some((w) => /Dispute 11: seat\(s\) round\/vote 0\/0 can no longer vote/.test(w)), "the current-round wording is not used for an earlier round");
    // Round 1 opened in an appeal: drawing done, evidence over as soon as anyone calls passPeriod.
    const appeal = v1Chain(GNOSIS, { disputes: { 13: dispute({ court: 0n, period: 0, rounds: [[seat(OTHER), seat(OTHER), seat(OTHER)], [seat(JUROR), ...others(6)]] }) }, drawLogs: [drawLog(JUROR, 13, 1, 0, 999_000)] });
    const human = await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(appeal), "--human"]);
    assert.equal(human.code, 0, human.out);
    assert.match(human.stdout, /time up .* at the latest: appeal round, ends as soon as drawing completes/);
  });

  it("commit and vote refuse a non-zero choice when numberOfChoices > 1,000; choice 0 and reveal stay allowed", async () => {
    const HUGE = (1n << 256n) - 1n;
    const file = tmp("ballot-salt.txt");
    fs.writeFileSync(file, `0x${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
    const hidden = () => v1Chain(GNOSIS, { disputes: { 41: dispute({ court: 21n, choices: HUGE, period: 1, rounds: [[seat(JUROR), seat(OTHER)]] }) }, drawLogs: [drawLog(JUROR, 41, 0, 0, 999_000)] });
    const commitArgs = (choice) => ["commit", "--dispute", "41", "--choice", choice, "--salt-file", file, "--address", JUROR, "--rpc-url", rpcFor(hidden())];
    let output = expectJson(await cli(commitArgs("1")), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, new RegExp(`dispute 41 has numberOfChoices ${HUGE} \\(> 1,000\\).*refuses every non-zero choice there, even when the options are a list \\(every Reality\\.eth dispute has 2\\^256-1 or 2\\^256-2\\)\\. Vote it in the Kleros Court interface`));
    assert.ok(!fs.existsSync(`${file}.commit.json`), "a refused commit binds no salt");
    output = expectJson(await cli(commitArgs("0")), 0);
    assert.deepEqual(decodeFunctionData({ abi: klAbi, data: output.transaction.data }).args.slice(0, 2), [41n, [0n]]);
    const seats = expectJson(await cli(["seats", "--address", JUROR, "--rpc-url", rpcFor(hidden())]), 0);
    assert.ok(seats.warnings.some((w) => /^Dispute 41 has numberOfChoices \d+ \(> 1,000\): the helper prepares only choice 0 there, even when the options are a list .*Vote it in the Kleros Court interface/.test(w)), seats.warnings.join("\n"));
    const open = () => v1Chain(GNOSIS, { disputes: { 42: dispute({ court: 18n, choices: HUGE - 1n, period: 2, rounds: [[seat(JUROR)]] }) } });
    output = expectJson(await cli(["vote", "--dispute", "42", "--choice", "2", "--address", JUROR, "--rpc-url", rpcFor(open())]), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /dispute 42 has numberOfChoices \d+ \(> 1,000\).*refuses every non-zero choice/);
    expectJson(await cli(["vote", "--dispute", "42", "--choice", "0", "--address", JUROR, "--rpc-url", rpcFor(open())]), 0);
    // A reveal sends exactly what was committed, whatever answer it encodes.
    const answer = (1n << 200n) + 1n;
    const chain = v1Chain(GNOSIS, { disputes: { 43: dispute({ court: 21n, choices: HUGE, period: 2, rounds: [[seat(JUROR, { commit: commitOf(answer, salt) })]] }) } });
    const result = await cli(["reveal", "--dispute", "43", "--choice", answer.toString(), "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(chain)]);
    output = expectJson(result, 0);
    assertNoSalt(result, salt, "reveal on a non-list ballot");
    assert.deepEqual(output.seats.commitMatches, ["0"]);
  });

  // ---- wallets ---------------------------------------------------------------
  it("status: an EIP-7702 delegated EOA is not called a contract wallet, but keeps the 2,300-gas caveat", async () => {
    const delegate = "0x1111111111111111111111111111111111111111";
    const code = { [getAddress(GNOSIS.kl)]: "0x6080", [getAddress(GNOSIS.token)]: "0x6080", [getAddress(GNOSIS.xPnk)]: "0x6080", [JUROR]: `0xef0100${delegate.slice(2)}` };
    const output = expectJson(await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS, { code }))]), 0);
    assert.equal(output.contractWallet, false);
    assert.equal(output.eip7702Delegate, getAddress(delegate));
    assert.ok(output.warnings.some((w) => w.includes(`is an EIP-7702 delegated EOA (delegate ${getAddress(delegate)}), not a contract wallet`) && /send\(\) \(2,300 gas\)/.test(w)), output.warnings.join("\n"));
    assert.ok(!output.warnings.some((w) => /Use a plain EOA/.test(w)));
  });

  // ---- receipt: token calls ------------------------------------------------------
  const transferLog = (token, from, to, value) => ({ address: token, topics: encodeEventTopics({ abi: tokenAbi, eventName: "Transfer", args: { from, to } }), data: encodeAbiParameters(parseAbiParameters("uint256"), [value]) });
  const approvalLog = (token, owner, spender, value) => ({ address: token, topics: encodeEventTopics({ abi: tokenAbi, eventName: "Approval", args: { owner, spender } }), data: encodeAbiParameters(parseAbiParameters("uint256"), [value]) });
  const stakeSetLog = (account, court, stake, total) => ({ address: GNOSIS.kl, topics: encodeEventTopics({ abi: klAbi, eventName: "StakeSet", args: { _address: account } }), data: encodeAbiParameters(parseAbiParameters("uint256, uint128, uint256"), [court, stake, total]) });

  it("receipt: a token transaction must be the exact approve / deposit / request the helper prepares, with its events", async () => {
    const chain = v1Chain(GNOSIS);
    const amount = 1_200n * E18;
    mined(chain, TX(21), { to: GNOSIS.xPnk, input: encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [GNOSIS.token, amount] }), logs: [approvalLog(GNOSIS.xPnk, JUROR, GNOSIS.token, amount)] });
    mined(chain, TX(22), { to: GNOSIS.token, input: encodeFunctionData({ abi: tokenAbi, functionName: "deposit", args: [amount] }), logs: [transferLog(GNOSIS.token, ZERO, JUROR, amount), transferLog(GNOSIS.xPnk, JUROR, GNOSIS.token, amount), approvalLog(GNOSIS.xPnk, JUROR, GNOSIS.token, 0n)] });
    // withdraw burns stPNK and returns xPNK — events exist, but it is not a deposit.
    mined(chain, TX(23), { to: GNOSIS.token, input: encodeFunctionData({ abi: tokenAbi, functionName: "withdraw", args: [amount] }), logs: [transferLog(GNOSIS.token, JUROR, ZERO, amount), transferLog(GNOSIS.xPnk, GNOSIS.token, JUROR, amount)] });
    mined(chain, TX(24), { to: GNOSIS.xPnk, input: encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [OTHER, amount] }), logs: [approvalLog(GNOSIS.xPnk, JUROR, OTHER, amount)] });
    mined(chain, TX(25), { to: GNOSIS.token, input: encodeFunctionData({ abi: tokenAbi, functionName: "deposit", args: [amount] }) });
    mined(chain, TX(26), { to: GNOSIS.xPnk, input: encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [OTHER, amount] }), logs: [transferLog(GNOSIS.xPnk, JUROR, OTHER, amount)] });
    const rpc = rpcFor(chain);
    let output = expectJson(await cli(["receipt", "--tx", TX(21), "--rpc-url", rpc]), 0);
    assert.equal(output.effect.function, "xPNK.approve");
    assert.equal(output.effect.confirmed, true);
    output = expectJson(await cli(["receipt", "--tx", TX(22), "--rpc-url", rpc]), 0);
    assert.equal(output.effect.function, "stPNK.deposit");
    assert.equal(output.effect.amount.amount, "1200");
    assert.equal(output.effect.confirmed, true);
    output = expectJson(await cli(["receipt", "--tx", TX(23), "--rpc-url", rpc]), 2);
    assert.equal(output.effect.function, "stPNK.withdraw");
    assert.match(output.blocking.join(" "), /calls stPNK\.withdraw, which is not a transaction this helper prepared/);
    output = expectJson(await cli(["receipt", "--tx", TX(24), "--rpc-url", rpc]), 2);
    assert.match(output.blocking.join(" "), new RegExp(`calls xPNK\\.approve to ${OTHER} \\(not stPNK .*not a transaction this helper prepared`));
    output = expectJson(await cli(["receipt", "--tx", TX(25), "--rpc-url", rpc]), 2);
    assert.match(output.blocking.join(" "), /did not emit both the stPNK mint/);
    output = expectJson(await cli(["receipt", "--tx", TX(26), "--rpc-url", rpc]), 2);
    assert.match(output.blocking.join(" "), /calls xPNK\.transfer, which is not a transaction this helper prepared/);
    // Sepolia: the faucet's request() with its payout; a call straight to test PNK is never one of ours.
    const sep = v1Chain(SEPOLIA);
    mined(sep, TX(27), { to: SEPOLIA.faucet, input: encodeFunctionData({ abi: faucetAbi, functionName: "request" }), logs: [transferLog(SEPOLIA.token, SEPOLIA.faucet, JUROR, 10_000n * E18)] });
    mined(sep, TX(28), { to: SEPOLIA.token, input: encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [OTHER, 1n] }), logs: [transferLog(SEPOLIA.token, JUROR, OTHER, 1n)] });
    mined(sep, TX(29), { to: SEPOLIA.faucet, input: encodeFunctionData({ abi: faucetAbi, functionName: "request" }) });
    const sepRpc = rpcFor(sep);
    output = expectJson(await cli(["receipt", "--tx", TX(27), "--rpc-url", sepRpc]), 0);
    assert.equal(output.effect.function, "faucet.request");
    assert.equal(output.effect.received.amount, "10000");
    output = expectJson(await cli(["receipt", "--tx", TX(28), "--rpc-url", sepRpc]), 2);
    assert.match(output.blocking.join(" "), /calls PNK\.transfer, which is not a transaction this helper prepared/);
    output = expectJson(await cli(["receipt", "--tx", TX(29), "--rpc-url", sepRpc]), 2);
    assert.match(output.blocking.join(" "), /emitted no PNK Transfer from the faucet/);
  });

  // ---- receipt: only transactions sent straight to the helper's contracts ------
  it("receipt: a transaction sent anywhere else (a smart-account or EIP-7702 batch, a contract creation) blocks and points to seats / status", async () => {
    const chain = v1Chain(GNOSIS, { disputes: { 7: dispute({ court: 21n, period: 2, rounds: [[seat(JUROR, { commit: commitOf(1n, salt), choice: 1n, voted: true }), seat(OTHER)]] }) } });
    // A batch run by the juror's own EIP-7702 account: a castVote carrying the salt, and a StakeSet for the juror in the logs.
    const inner = encodeFunctionData({ abi: klAbi, functionName: "castVote", args: [7n, [0n], 1n, salt] });
    mined(chain, TX(31), { from: JUROR, to: JUROR, input: `0x34fcd5be${GNOSIS.kl.slice(2).toLowerCase()}${inner.slice(2)}`, logs: [stakeSetLog(JUROR, 18n, 1_200n * E18, 1_200n * E18)] });
    mined(chain, TX(32), { from: JUROR, to: null, input: "0x6080" });
    const message = (hash, to) => `Transaction ${hash} was sent to ${to}. The helper confirms only transactions sent straight to KlerosLiquid, stPNK or xPNK on Gnosis: check the result with seats --dispute ID (a vote) or status (a stake) instead.`;
    for (const human of [false, true]) {
      const result = await cli(["receipt", "--tx", TX(31), "--rpc-url", rpcFor(chain), ...(human ? ["--human"] : [])]);
      assert.equal(result.code, 2, result.out);
      assertNoSalt(result, salt, `batched castVote receipt${human ? " --human" : ""}`);
      if (!human) assert.deepEqual([result.json.blocking, result.json.effect], [[message(TX(31), JUROR)], {}]);
    }
    let output = expectJson(await cli(["receipt", "--tx", TX(32), "--rpc-url", rpcFor(chain)]), 2);
    assert.deepEqual(output.blocking, [message(TX(32), "no address (contract creation)")]);
    // Ethereum Sepolia lists its own contracts.
    const sep = v1Chain(SEPOLIA);
    mined(sep, TX(33), { to: OTHER, input: "0x" });
    output = expectJson(await cli(["receipt", "--tx", TX(33), "--rpc-url", rpcFor(sep)]), 2);
    assert.match(output.blocking.join(" "), new RegExp(`^Transaction ${TX(33)} was sent to ${OTHER}\\. The helper confirms only transactions sent straight to KlerosLiquid, PNK or the test-PNK faucet on Ethereum Sepolia: check the result with seats --dispute ID \\(a vote\\) or status \\(a stake\\) instead\\.$`));
  });

  // ---- commit: one salt per dispute and round -----------------------------------
  it("commit: binds the salt file to one dispute and round, refuses it anywhere else, and accepts a replaced file", async () => {
    const file = tmp("bound-salt.txt");
    const fresh = () => BigInt(`0x${crypto.randomBytes(32).toString("hex")}`);
    const first = fresh();
    fs.writeFileSync(file, `0x${first.toString(16).padStart(64, "0")}\n`, { mode: 0o600 });
    const hidden = (period = 1, rounds = [[seat(JUROR), seat(OTHER)]]) => dispute({ court: 21n, period, rounds });
    const two = v1Chain(GNOSIS, { disputes: { 7: hidden(), 9: hidden() } });
    const args = (id, chain) => ["commit", "--dispute", String(id), "--choice", "1", "--salt-file", file, "--address", JUROR, "--rpc-url", rpcFor(chain)];
    // A blocked commit (evidence period) writes no binding.
    let output = expectJson(await cli(args(7, v1Chain(GNOSIS, { disputes: { 7: hidden(0) } }))), 2);
    assert.equal(output.saltBinding.status, "not-written (blocked)");
    assert.match(output.saltBinding.rule, /^No binding was written: this salt file is not bound to any dispute yet\. One fresh salt per dispute and round/);
    assert.doesNotMatch(output.saltBinding.rule, /now refused/);
    assert.ok(!fs.existsSync(`${file}.commit.json`));
    let result = await cli(args(7, two));
    output = expectJson(result, 0);
    assertNoSalt(result, first, "commit with binding");
    assert.equal(output.saltBinding.status, "created");
    assert.match(output.saltBinding.rule, /^One fresh salt per dispute and round: this salt file is now refused for any other dispute or round/);
    assert.equal(output.saltBinding.file, `${file}.commit.json`);
    assert.equal(fs.statSync(`${file}.commit.json`).mode & 0o777, 0o600);
    const binding = fs.readFileSync(`${file}.commit.json`, "utf8");
    for (const form of saltForms(first)) assert.ok(!binding.toLowerCase().includes(form), "binding holds no salt");
    assert.deepEqual((({ network, chainId, disputeId, round }) => ({ network, chainId, disputeId, round }))(JSON.parse(binding)), { network: "gnosis", chainId: 100, disputeId: "7", round: "0" });
    assert.ok(!/choice/i.test(Object.keys(JSON.parse(binding)).join(",")), "binding holds no choice");
    // Same dispute and round again: fine.
    assert.equal(expectJson(await cli(args(7, two)), 0).saltBinding.status, "matches");
    // Another dispute, an appeal round of the same dispute, or another network: refused.
    output = expectJson(await cli(args(9, two)), 1);
    assert.equal(output.kind, "input");
    assert.match(output.error, /was already used for a commit on gnosis dispute 7 round 0 .*one fresh salt per dispute and round.*new-salt/);
    output = expectJson(await cli(args(7, v1Chain(GNOSIS, { disputes: { 7: hidden(1, [[seat(JUROR), seat(OTHER)], [seat(JUROR), seat(OTHER), seat(OTHER)]]) } }))), 1);
    assert.match(output.error, /already used for a commit on gnosis dispute 7 round 0/);
    output = expectJson(await cli(args(7, v1Chain(SEPOLIA, { disputes: { 7: dispute({ court: 4n, period: 1, rounds: [[seat(JUROR)]] }) } }))), 1);
    assert.match(output.error, /already used for a commit on gnosis dispute 7 round 0/);
    // The file replaced by a new salt at the same path is a new salt.
    fs.rmSync(file);
    fs.writeFileSync(file, `0x${fresh().toString(16).padStart(64, "0")}\n`, { mode: 0o600 });
    output = expectJson(await cli(args(9, two)), 0);
    assert.equal(output.saltBinding.status, "created");
    assert.equal(JSON.parse(fs.readFileSync(`${file}.commit.json`, "utf8")).disputeId, "9");
    // A stale binding is replaced atomically: a symlink planted at the sidecar path is
    // replaced by a regular file, never followed (F21).
    const victim = tmp("victim.json");
    fs.writeFileSync(victim, fs.readFileSync(`${file}.commit.json`, "utf8"));
    const victimBefore = fs.readFileSync(victim, "utf8");
    fs.rmSync(`${file}.commit.json`);
    fs.symlinkSync(victim, `${file}.commit.json`);
    fs.rmSync(file);
    fs.writeFileSync(file, `0x${fresh().toString(16).padStart(64, "0")}\n`, { mode: 0o600 });
    output = expectJson(await cli(args(7, two)), 0);
    assert.equal(output.saltBinding.status, "created");
    assert.equal(fs.readFileSync(victim, "utf8"), victimBefore, "the symlink target is untouched");
    assert.ok(!fs.lstatSync(`${file}.commit.json`).isSymbolicLink(), "the sidecar is now a regular file");
    assert.equal(fs.statSync(`${file}.commit.json`).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(`${file}.commit.json`, "utf8")).disputeId, "7");
    assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp")), [], "no temp file left behind");
    // A binding this helper did not write is not guessed at.
    const odd = tmp("odd-salt.txt");
    fs.writeFileSync(odd, `0x${fresh().toString(16).padStart(64, "0")}\n`, { mode: 0o600 });
    fs.writeFileSync(`${odd}.commit.json`, "{}\n");
    output = expectJson(await cli(["commit", "--dispute", "7", "--choice", "1", "--salt-file", odd, "--address", JUROR, "--rpc-url", rpcFor(two)]), 1);
    assert.match(output.error, /is not one this helper wrote/);
  });

  // ---- salt scrubbing on every printer ------------------------------------------
  it("commit and reveal --human never show the salt", async () => {
    let result = await cli(["commit", "--dispute", "7", "--choice", "2", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(commitChain()), "--human"]);
    assert.equal(result.code, 0, result.out);
    assertNoSalt(result, salt, "commit --human");
    const c = commitOf(1n, salt);
    result = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(revealChain([[seat(JUROR, { commit: c })]])), "--human", "--tx-out", tmp("human-tx.json")]);
    assert.equal(result.code, 0, result.out);
    assertNoSalt(result, salt, "reveal --human");
    assert.match(result.stdout, /withheld: contains the salt/);
  });

  it("a node that echoes the salt back is scrubbed from stdout JSON, --human, stderr and DEBUG stacks", async () => {
    const c = commitOf(1n, salt);
    const isCastVote = (data) => { try { return decodeFunctionData({ abi: klAbi, data }).functionName === "castVote"; } catch { return false; } };
    const word = salt.toString(16).padStart(64, "0");
    const echoing = (error) => {
      const chain = revealChain([[seat(JUROR, { commit: c })]]);
      const handle = chain.handle;
      chain.handle = (method, params) => {
        if (method === "eth_call" && isCastVote(params[0].data)) throw error();
        return handle(method, params);
      };
      return chain;
    };
    const base = (chain) => ["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(chain)];
    // A revert whose reason echoes the salt: blocked (exit 2), the reason is printed — scrubbed.
    for (const human of [false, true]) {
      const result = await cli([...base(echoing(() => new RpcError(3, `execution reverted: salt ${salt} 0x${word}`, "0x"))), ...(human ? ["--human"] : [])], { spawn: true, env: { DEBUG: "1" } });
      assert.equal(result.code, 2, result.out);
      assertNoSalt(result, salt, `echoed revert${human ? " --human" : ""}`);
      assert.match(result.stdout, /<salt-withheld>/, "the echo reached the output and was scrubbed");
    }
    // A node failure whose message echoes the salt: network error (exit 1) on stdout, stderr and the DEBUG stack.
    const result = await cli(base(echoing(() => new RpcError(-32000, `boom ${salt} ${word}`))), { spawn: true, env: { DEBUG: "1" } });
    assert.equal(result.code, 1, result.out);
    assert.equal(result.json.kind, "network");
    assertNoSalt(result, salt, "echoed node failure");
    assert.match(result.stdout, /<salt-withheld>/);
    assert.match(result.stderr, /<salt-withheld>/);
    assert.match(result.stderr, /\n\s+at /, "DEBUG=1 printed a stack");
  });

  // ---- exit codes and salt hygiene as a real process -------------------------
  it("exit codes are process exit codes: 0 ok, 2 blocking, 1 refused, 64 usage — and DEBUG stacks never carry the salt", async () => {
    const c = commitOf(2n, salt);
    const ok = await cli(["status", "--address", JUROR, "--rpc-url", rpcFor(v1Chain(GNOSIS))], { spawn: true });
    assert.equal(ok.code, 0, ok.out);
    const blocked = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(revealChain([[seat(JUROR, { commit: c })]]))], { spawn: true, env: { DEBUG: "1" } });
    assert.equal(blocked.code, 2, blocked.out);
    assertNoSalt(blocked, salt, "spawned reveal mismatch");
    // A transport failure mid-reveal under DEBUG prints a stack: still no salt.
    const flaky = revealChain([[seat(JUROR, { commit: commitOf(1n, salt) })]]);
    const handle = flaky.handle;
    flaky.handle = (method, params) => {
      if (method === "eth_call" && (() => { try { return decodeFunctionData({ abi: klAbi, data: params[0].data }).functionName === "castVote"; } catch { return false; } })()) throw new HttpStatus(503, "overloaded");
      return handle(method, params);
    };
    const failed = await cli(["reveal", "--dispute", "7", "--choice", "1", "--salt-file", saltFile, "--address", JUROR, "--rpc-url", rpcFor(flaky)], { spawn: true, env: { DEBUG: "1" } });
    assert.equal(failed.code, 1, failed.out);
    assert.equal(failed.json.kind, "network");
    assertNoSalt(failed, salt, "spawned reveal with DEBUG stack");
    const usage = await cli(["stake", "--court", "21", "--amount", "1200", "--address", JUROR], { spawn: true });
    assert.equal(usage.code, 64, usage.out);
  });
});
