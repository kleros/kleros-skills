// Behaviour tests for the kleros-v1-governor helper's on-chain commands, fully offline.
//
// Harness (test-only; test/ is stripped from master):
// - RPC: test/helpers/rpc-stub.js serves a small model of KlerosGovernor (`governor()`
//   below), written from the contract's source independently of the helper: it keeps
//   sessions, lists, deposits and appeal rounds, enforces the contract's requires, and
//   answers eth_call, eth_estimateGas and eth_simulateV1. `model.send(transaction)` applies
//   a transaction the helper printed, so a wrong order, hash, position or value reverts
//   here as it would on chain. eth_getCode returns the real bytecode (the helper pins it).
// - Web: `globalThis.fetch` is replaced. Snapshot, Sourcify, the signature database and
//   Blockscout answer from `web`; any other host fails the test.
// - Most tests call the helper's exported `main(argv)` in-process; one spawns it.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { startRpcStub, RpcError, HttpStatus } = require("./helpers/rpc-stub.js");

const scriptsDir = path.join(__dirname, "..", "kleros-v1-governor", "scripts");
const script = path.join(scriptsDir, "v1-governor.ts");
const tsxLoader = path.join(scriptsDir, "node_modules", "tsx", "dist", "loader.mjs");
const viemEntry = path.join(scriptsDir, "node_modules", "viem");
const haveDeps = fs.existsSync(tsxLoader) && fs.existsSync(viemEntry);
if (!haveDeps && process.env.CI) throw new Error("CI is set but kleros-v1-governor/scripts deps are missing: run `npm ci --ignore-scripts --prefix kleros-v1-governor/scripts` before `npm test`");
const skipReason = haveDeps ? false : "helper deps missing: run `npm ci --ignore-scripts --prefix kleros-v1-governor/scripts`";
const viem = haveDeps ? require(viemEntry) : {};
const { concatHex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, encodePacked, getAddress, keccak256, parseAbi, toFunctionSelector } = viem;
const CODE = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "kleros-v1-governor", "runtime-code.json"), "utf8"));

// Literal on purpose: an address or ABI that drifts in the helper makes these tests fail.
const GOV = "0xe5bcEa6F87aAEe4a81f64dfDB4d30d400e0e5cf4";
const POH = "0x327a29fcE0a6490E4236240Be176dAA282EcCfdF";
const KL = "0x988b3A538b618C7A603e1c11Ab82Cd16dbE28069";
const PNK = "0x93ED3FBe21207Ec2E8f2d3c3de6e058Cb73Bc04d";
const [A, B, C, D] = ["a", "b", "c", "d"].map((c) => `0x${c.repeat(40)}`).map((a) => (haveDeps ? getAddress(a) : a));
const SAFE = haveDeps ? getAddress(`0x${"5a".repeat(20)}`) : "";
const ZERO32 = `0x${"0".repeat(64)}`;
const MAX = (1n << 256n) - 1n;
const E18 = 10n ** 18n;
const START = 1_796_000_000n; // the session's start
const DAY = 86_400n;
const EXTRA = `0x${(4n).toString(16).padStart(64, "0")}${(5n).toString(16).padStart(64, "0")}`; // court 4, 5 jurors

const abi = haveDeps ? parseAbi([
  "function arbitrator() view returns (address)", "function arbitratorExtraData() view returns (bytes)",
  "function submissionBaseDeposit() view returns (uint256)", "function submissionTimeout() view returns (uint256)",
  "function executionTimeout() view returns (uint256)", "function withdrawTimeout() view returns (uint256)",
  "function sharedMultiplier() view returns (uint256)", "function winnerMultiplier() view returns (uint256)",
  "function loserMultiplier() view returns (uint256)", "function MULTIPLIER_DIVISOR() view returns (uint256)",
  "function lastApprovalTime() view returns (uint256)", "function shadowWinner() view returns (uint256)",
  "function getExpendableFunds() view returns (uint256)", "function getCurrentSessionNumber() view returns (uint256)",
  "function getNumberOfCreatedLists() view returns (uint256)", "function getSubmittedLists(uint256) view returns (uint256[])",
  "function getSessionRoundsNumber(uint256) view returns (uint256)", "function getRoundInfo(uint256,uint256) view returns (uint256[], bool[], uint256, uint256)",
  "function getContributions(uint256,uint256,address) view returns (uint256[])", "function getNumberOfTransactions(uint256) view returns (uint256)",
  "function getTransactionInfo(uint256,uint256) view returns (address, uint256, bytes, bool)",
  "function sessions(uint256) view returns (uint256, uint256, uint256, uint8, uint256)",
  "function submissions(uint256) view returns (address, uint256, bytes32, uint256, bool, uint256)",
  "function submitList(address[],uint256[],bytes,uint256[],string) payable", "function withdrawTransactionList(uint256,bytes32)",
  "function executeSubmissions()", "function fundAppeal(uint256) payable", "function withdrawFeesAndRewards(address,uint256,uint256,uint256)",
  "function executeTransactionList(uint256,uint256,uint256)", "function submitEvidence(string)",
]) : [];
const arbAbi = haveDeps ? parseAbi([
  "function arbitrationCost(bytes) view returns (uint256)", "function appealCost(uint256,bytes) view returns (uint256)",
  "function appealPeriod(uint256) view returns (uint256, uint256)", "function disputeStatus(uint256) view returns (uint8)", "function currentRuling(uint256) view returns (uint256)",
]) : [];
const klAbi = haveDeps ? parseAbi(["function changeSubcourtMinStake(uint96 _subcourtID, uint256 _minStake)", "function executeGovernorProposal(address _destination, uint256 _amount, bytes _data)"]) : [];
const pnkAbi = haveDeps ? parseAbi(["function changeController(address _newController)", "function transfer(address _to, uint256 _amount) returns (bool)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]) : [];
const eventAbi = haveDeps ? parseAbi(["event ListSubmitted(uint256 indexed _listID, address indexed _submitter, uint256 indexed _session, string _description)", "event Dispute(address indexed _arbitrator, uint256 indexed _disputeID, uint256 _metaEvidenceID, uint256 _evidenceGroupID)", "event Ruling(address indexed _arbitrator, uint256 indexed _disputeID, uint256 _ruling)"]) : [];

// ---------------------------------------------------------------------------
// The contract model
// ---------------------------------------------------------------------------
class Revert extends Error {}
const need = (condition, reason) => { if (!condition) throw new Revert(reason); };
const hex = (value) => `0x${BigInt(value).toString(16)}`;
const subCap = (a, b) => (b > a ? 0n : a - b);
const callHashOf = (t) => keccak256(encodePacked(["address", "uint256", "bytes"], [t.to, t.value, t.data]));
const copyOf = (s) => ({ ...s, sessions: structuredClone(s.sessions), subs: structuredClone(s.subs), dispute: structuredClone(s.dispute) });
const newSession = () => ({ ruling: 0n, disputeId: 0n, sumDeposit: 0n, status: 0, offset: 0n, lists: [], rounds: [] });
const newRound = () => ({ paid: {}, full: {}, rewards: 0n, success: 0n, by: {} });

/// A governor with an open, empty session. Fields can be overridden; `needs(call)` says
/// whether a list's call works: { ok, reason, uses, forward, burns } (gas used, gas it must
/// be given, and whether it hits an invalid opcode, which takes all the gas it was given).
function governor(overrides = {}) {
  const state = {
    address: GOV, chainId: 1, code: CODE.kleros, now: START + DAY, number: 26_000_000n, blockGasLimit: 60_000_000n,
    base: 41n * E18 / 10n, submissionTimeout: 626_400n, executionTimeout: 604_800n, withdrawTimeout: 3_600n,
    shared: 10_000n, winner: 10_000n, loser: 20_000n, lastApproval: START, shadow: MAX, sessions: [newSession(), newSession()], subs: [],
    funds: 2n * E18, reserved: 0n, // the governor's balance and the part it holds for others
    arbitrationCost: 13n * E18 / 100n, appealCost: 286n * E18 / 1000n, dispute: null, nextDispute: 1689n,
    wallets: {}, contracts: {}, needs: () => ({ ok: true }), noSimulation: false, requests: [], txs: {}, fail: null,
    ...overrides,
  };
  const cur = (s) => s.sessions.at(-1);
  const known = (data) => { try { return decodeFunctionData({ abi, data }); } catch { return { functionName: "fallback" }; } }; // accepts any call, does nothing
  const write = (s, tx) => { // a transaction to the governor; throws Revert as the contract would
    const { functionName, args = [] } = known(tx.data);
    const ses = cur(s);
    const value = tx.value ?? 0n;
    s.funds += value;
    const inPeriod = s.now - s.lastApproval <= s.submissionTimeout + ses.offset;
    if (functionName === "submitList") {
      need(inPeriod, "Submission time has ended.");
      const [targets, values, data, sizes, description] = args;
      need(targets.length === values.length && targets.length === sizes.length, "Incorrect input.");
      const deposit = s.base + s.arbitrationCost;
      need(value >= deposit, "Submission deposit must be paid in full.");
      let at = 2;
      let last = 0n;
      let hash = ZERO32;
      const txs = targets.map((to, i) => {
        const bytes = `0x${data.slice(at, at + Number(sizes[i]) * 2)}`;
        at += Number(sizes[i]) * 2;
        const one = callHashOf({ to, value: values[i], data: bytes });
        need(BigInt(one) >= last, "The transactions are in incorrect order.");
        last = BigInt(one);
        hash = keccak256(concatHex([one, hash]));
        return { to, value: values[i], data: bytes, executed: false };
      });
      need(!ses.lists.some((id) => s.subs[Number(id)].hash === hash), "The same list was already submitted earlier.");
      s.subs.push({ submitter: tx.from, deposit, hash, time: s.now, approved: false, approvalTime: 0n, txs, description });
      ses.lists.push(BigInt(s.subs.length - 1));
      ses.sumDeposit += deposit;
      if (ses.lists.length === 1) ses.offset = s.now - s.lastApproval;
      s.funds -= value - deposit;
      s.reserved += deposit;
    } else if (functionName === "withdrawTransactionList") {
      const row = s.subs[Number(ses.lists[Number(args[0])])];
      need(row, "invalid");
      need(s.now - s.lastApproval <= s.submissionTimeout / 2n, "Lists can be withdrawn only in the first half of the period.");
      need(row.hash === args[1], "Provided hash doesn't correspond with submission ID.");
      need(getAddress(row.submitter) === getAddress(tx.from), "Can't withdraw the list created by someone else.");
      need(s.now - row.time <= s.withdrawTimeout, "Withdrawing time has passed.");
      ses.lists[Number(args[0])] = ses.lists.at(-1);
      ses.lists.pop();
      ses.sumDeposit -= row.deposit;
      s.funds -= row.deposit;
      s.reserved -= row.deposit;
    } else if (functionName === "executeSubmissions") {
      need(!inPeriod, "Submission time has not ended yet.");
      need(ses.status === 0, "Can't approve transaction list while dispute is active.");
      if (ses.lists.length < 2) {
        if (ses.lists.length === 1) approve(s, ses, ses.lists[0]);
        next(s, ses, 0n);
      } else {
        ses.status = 1;
        ses.disputeId = s.nextDispute;
        ses.sumDeposit -= s.arbitrationCost;
        s.funds -= s.arbitrationCost;
        s.reserved -= s.arbitrationCost;
        ses.rounds.push(newRound());
        s.dispute = { status: 0, ruling: 0n, start: 0n, end: 0n };
      }
    } else if (functionName === "fundAppeal") {
      need(ses.status === 1, "No dispute to appeal.");
      need(s.dispute.status === 1, "Dispute is not appealable.");
      const position = Number(args[0]);
      const { ruling, start, end } = s.dispute;
      need(s.now >= start && s.now < end, "Appeal fees must be paid within the appeal period.");
      const wins = ruling === BigInt(position + 1);
      if (!wins && ruling !== 0n) need(s.now - start < (end - start) / 2n, "The loser must pay during the first half of the appeal period.");
      const round = ses.rounds.at(-1);
      need(!round.full[position], "Appeal fee has already been paid.");
      const total = s.appealCost + s.appealCost * (wins ? s.winner : ruling === 0n ? s.shared : s.loser) / 10_000n;
      const missing = total - (round.paid[position] ?? 0n);
      const taken = value < missing ? value : missing;
      round.paid[position] = (round.paid[position] ?? 0n) + taken;
      const who = (round.by[getAddress(tx.from)] ??= {});
      who[position] = (who[position] ?? 0n) + taken;
      s.funds -= value - taken;
      s.reserved += taken;
      if (round.paid[position] >= total) {
        round.full[position] = true;
        round.rewards += total;
        round.success += total;
        if (s.shadow === MAX) s.shadow = BigInt(position);
        else {
          s.shadow = MAX;
          round.rewards -= s.appealCost;
          s.funds -= s.appealCost;
          s.reserved -= s.appealCost;
          ses.rounds.push(newRound());
          s.dispute = { status: 0, ruling: 0n, start: 0n, end: 0n };
        }
      }
    } else if (functionName === "withdrawFeesAndRewards") {
      const [who, sessionId, roundId, position] = args;
      const old = s.sessions[Number(sessionId)];
      need(old.status === 2, "Session has an ongoing dispute.");
      const round = old.rounds[Number(roundId)];
      const mine = round.by[getAddress(who)]?.[Number(position)] ?? 0n;
      const winner = Number(old.ruling) - 1;
      const reward = !round.full[position] ? mine : old.ruling === 0n || !round.full[winner] ? mine * round.rewards / round.success : winner === Number(position) ? mine * round.rewards / round.paid[position] : 0n;
      if (mine) round.by[getAddress(who)][Number(position)] = 0n;
      s.funds -= reward;
      s.reserved -= reward;
      s.paidOut = { who: getAddress(who), reward };
    } else if (functionName === "executeTransactionList") {
      const [id, cursor, count] = args;
      const row = s.subs[Number(id)];
      need(row?.approved, "Can't execute list that wasn't approved.");
      need(s.now - row.approvalTime <= s.executionTimeout, "Time to execute the transaction list has passed.");
      let left = (tx.gas ?? 50_000_000n) - 25_000n;
      let used = 25_000n;
      row.txs.forEach((one, i) => {
        if (BigInt(i) < cursor || (count !== 0n && BigInt(i) >= cursor + count) || one.executed || one.value > subCap(s.funds, s.reserved)) return;
        const { ok, uses = 40_000n, forward = uses, burns = false } = s.needs(one);
        if (burns || left * 63n / 64n < forward) { // all the gas it was given is gone
          used += left * 63n / 64n;
          left -= left * 63n / 64n;
          need(!s.tight || left > BigInt(row.txs.length - i) * 25_000n, "out of gas"); // the loop itself needs gas to reach the end
          return;
        }
        if (!ok) return; // skipped, the transaction goes on
        one.executed = true;
        s.funds -= one.value;
        left -= uses;
        used += uses;
      });
      return used;
    } // submitEvidence and anything else: the Kleros DAO governor's fallback accepts it and does nothing
    return 150_000n;
  };
  const approve = (s, ses, id) => {
    Object.assign(s.subs[Number(id)], { approved: true, approvalTime: s.now });
    s.funds -= ses.sumDeposit;
  };
  const next = (s, ses, ruling) => {
    s.reserved -= ses.sumDeposit;
    Object.assign(ses, { status: 2, ruling, sumDeposit: 0n });
    s.shadow = MAX;
    s.lastApproval = s.now;
    s.sessions.push(newSession());
  };
  const read = (s, data) => {
    const { functionName, args = [] } = known(data);
    const ses = s.sessions[Number(args[0] ?? 0n)];
    const row = s.subs[Number(args[0] ?? 0n)];
    const round = () => ses.rounds[Number(args[1])];
    const values = {
      arbitrator: () => s.arbitrator ?? KL, arbitratorExtraData: () => EXTRA, submissionBaseDeposit: () => s.base, submissionTimeout: () => s.submissionTimeout, executionTimeout: () => s.executionTimeout,
      withdrawTimeout: () => s.withdrawTimeout, sharedMultiplier: () => s.shared, winnerMultiplier: () => s.winner, loserMultiplier: () => s.loser, MULTIPLIER_DIVISOR: () => 10_000n,
      lastApprovalTime: () => s.lastApproval, shadowWinner: () => s.shadow, getExpendableFunds: () => subCap(s.funds, s.reserved), getCurrentSessionNumber: () => BigInt(s.sessions.length - 1),
      getNumberOfCreatedLists: () => BigInt(s.subs.length), getSubmittedLists: () => ses.lists, getSessionRoundsNumber: () => BigInt(ses.rounds.length),
      getRoundInfo: () => [ses.lists.map((_l, i) => round().paid[i] ?? 0n), ses.lists.map((_l, i) => round().full[i] ?? false), round().rewards, round().success],
      getContributions: () => ses.lists.map((_l, i) => round().by[getAddress(args[2])]?.[i] ?? 0n), getNumberOfTransactions: () => BigInt(row.txs.length),
      getTransactionInfo: () => { const t = row.txs[Number(args[1])]; return [t.to, t.value, t.data, t.executed]; },
      sessions: () => [ses.ruling, ses.disputeId, ses.sumDeposit, ses.status, ses.offset], submissions: () => [row.submitter, row.deposit, row.hash, row.time, row.approved, row.approvalTime],
    };
    if (!values[functionName]) return null;
    if ((functionName === "submissions" && !row) || (functionName === "sessions" && !ses)) throw new RpcError(-32000, "invalid opcode: INVALID");
    return encodeFunctionResult({ abi, functionName, result: values[functionName]() });
  };
  const revert = (error) => { if (error instanceof Revert) throw new RpcError(3, `execution reverted: ${error.message}`, `0x08c379a0${encodeAbiParameters([{ type: "string" }], [error.message]).slice(2)}`); throw error; };
  const balanceOf = (address) => (getAddress(address) === state.address ? state.funds : state.wallets[getAddress(address)] ?? 100n * E18);
  const codeOf = (address) => (getAddress(address) === state.address ? state.code : state.contracts[getAddress(address)] ? "0x6080" : "0x");
  const handle = (method, params) => {
    if (state.fail) state.fail(method, params);
    const [call] = params;
    switch (method) {
      case "eth_chainId": return hex(state.chainId);
      case "eth_getCode": return codeOf(params[0]);
      case "eth_getBalance": return hex(balanceOf(params[0]));
      case "eth_getTransactionCount": return hex(state.nonces?.[getAddress(params[0])] ?? 1n);
      case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return hex(1_000_000_000n);
      case "eth_getLogs": return [];
      case "eth_getBlockByNumber": return { number: hex(params[0] === "latest" ? state.number : params[0]), timestamp: hex(params[0] === "latest" ? state.now : state.blockTimes?.[BigInt(params[0])] ?? state.now - (state.number - BigInt(params[0])) * 12n), gasLimit: hex(state.blockGasLimit), gasUsed: "0x0", baseFeePerGas: hex(1_000_000_000n), transactions: [], hash: ZERO32, parentHash: ZERO32, extraData: "0x", logsBloom: "0x", difficulty: "0x0", nonce: "0x0000000000000000", size: "0x0", uncles: [] };
      case "eth_call": {
        const to = getAddress(call.to);
        if (to === state.address) return read(state, call.data) ?? "0x";
        if (to === getAddress(KL) || to === state.arbitrator) {
          const { functionName } = decodeFunctionData({ abi: arbAbi, data: call.data });
          const d = state.dispute;
          const result = { arbitrationCost: () => state.arbitrationCost, appealCost: () => state.appealCost, appealPeriod: () => [d.start, d.end], disputeStatus: () => d.status, currentRuling: () => d.ruling }[functionName]();
          return encodeFunctionResult({ abi: arbAbi, functionName, result });
        }
        if (to === getAddress(PNK)) return encodeFunctionResult({ abi: pnkAbi, ...(call.data === toFunctionSelector("decimals()") ? { functionName: "decimals", result: 18 } : { functionName: "symbol", result: "PNK" }) });
        const wallet = state.contracts[to]; // a plain transfer with the governor's gas
        if (wallet?.receives === false && BigInt(call.gas) === 23_300n && BigInt(call.value) === 1n) throw new RpcError(-32000, "out of gas");
        return "0x";
      }
      case "eth_estimateGas": {
        const value = BigInt(call.value ?? 0);
        if (value > balanceOf(call.from)) throw new RpcError(-32000, "insufficient funds for gas * price + value");
        try { write(copyOf(state), { ...call, value }); } catch (error) { revert(error); }
        return hex(state.estimate ?? 150_000n);
      }
      case "eth_simulateV1": {
        if (state.noSimulation) throw new RpcError(-32601, "the method eth_simulateV1 does not exist/is not available");
        const { calls, stateOverrides } = call.blockStateCalls[0];
        const s = copyOf(state);
        const override = stateOverrides?.[state.address]?.balance;
        if (override) s.funds = BigInt(override);
        // As geth does: a call with no gas gets all that is left in the block, and the whole
        // request is refused when a call's gas does not fit in what is left.
        let spent = 0n;
        const simulate = (one) => {
          const limit = one.gas ? BigInt(one.gas) : state.blockGasLimit - spent;
          if (limit < 21_000n) throw new RpcError(-38013, "err: intrinsic gas too low");
          if (spent + limit > state.blockGasLimit) throw new RpcError(-38015, `block gas limit reached: ${spent} >= ${state.blockGasLimit}`);
          const answer = simulateOne(one, limit);
          spent += BigInt(answer.gasUsed);
          return answer;
        };
        const simulateOne = (one, limit) => {
          const value = BigInt(one.value ?? 0);
          if (getAddress(one.to) === state.address) {
            const answer = read(s, one.data);
            if (answer) return { status: "0x1", returnData: answer, gasUsed: hex(30_000n) };
            try { return { status: "0x1", returnData: "0x", gasUsed: hex(write(s, { from: one.from, value, data: one.data, gas: limit })) }; } catch (error) { if (!(error instanceof Revert)) throw error; return { status: "0x0", returnData: "0x", gasUsed: "0x5208", error: { code: 3, message: `execution reverted: ${error.message}` } }; }
          }
          if (value > s.funds) throw new RpcError(-38014, "insufficient funds for gas * price + value");
          const { ok, reason = "execution reverted", uses = 40_000n, forward = uses, burns = false } = state.needs({ to: getAddress(one.to), value, data: one.data });
          if (burns || limit < forward) return { status: "0x0", returnData: "0x", gasUsed: hex(limit), error: { code: -32015, message: burns ? "invalid opcode: INVALID" : "out of gas" } };
          if (ok) s.funds -= value;
          return { status: ok ? "0x1" : "0x0", returnData: "0x", gasUsed: hex(uses), ...(ok ? {} : { error: { code: 3, message: reason } }) };
        };
        return [{ calls: calls.map(simulate) }];
      }
      case "eth_getTransactionReceipt": return state.txs[params[0]]?.receipt ?? null;
      case "eth_getTransactionByHash": return state.txs[params[0]]?.sent ?? null;
      default: throw new RpcError(-32601, `stub: unexpected ${method}`);
    }
  };
  let nextHash = 1n;
  return Object.assign(state, {
    handle,
    /// Apply a transaction printed by the helper, or any other: returns its hash. Throws Revert.
    send(tx, { status = "0x1", logs = [] } = {}) {
      state.number += 1n; // each transaction gets its own block, mined at the model's current time
      (state.blockTimes ??= {})[state.number] = state.now;
      const value = BigInt(tx.value ?? 0);
      const listsBefore = state.subs.length;
      const sessionBefore = state.sessions.length - 1;
      const statusBefore = cur(state).status;
      if (status === "0x1" && getAddress(tx.to) === state.address) {
        const copy = copyOf(state);
        write(copy, { ...tx, value, gas: tx.gas ? BigInt(tx.gas) : undefined });
        for (const key of ["sessions", "subs", "dispute", "funds", "reserved", "shadow", "lastApproval", "paidOut"]) state[key] = copy[key];
        state.wallets[getAddress(tx.from)] = balanceOf(tx.from) - value;
      }
      const log = (eventName, args, data) => ({ address: state.address, topics: encodeEventTopics({ abi: eventAbi, eventName, args }), data, blockNumber: hex(state.number), transactionHash: ZERO32, transactionIndex: "0x0", logIndex: "0x0", blockHash: ZERO32, removed: false });
      if (state.subs.length > listsBefore) logs.push(log("ListSubmitted", { _listID: BigInt(listsBefore), _submitter: tx.from, _session: BigInt(sessionBefore) }, encodeAbiParameters([{ type: "string" }], [state.subs.at(-1).description])));
      if (statusBefore === 0 && state.sessions[sessionBefore].status === 1) logs.push(log("Dispute", { _arbitrator: KL, _disputeID: state.nextDispute }, encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [0n, BigInt(sessionBefore)])));
      const hash = `0x${(nextHash++).toString(16).padStart(64, "0")}`;
      const common = { blockHash: ZERO32, blockNumber: hex(state.number), from: tx.from, to: tx.to, transactionIndex: "0x0" };
      state.txs[hash] = {
        sent: { ...common, hash, input: tx.data, value: hex(value), gas: "0x5208", gasPrice: "0x1", nonce: "0x0", type: "0x0", v: "0x1b", r: ZERO32, s: ZERO32 },
        receipt: { ...common, transactionHash: hash, status, logs, logsBloom: "0x", gasUsed: "0x5208", cumulativeGasUsed: "0x5208", effectiveGasPrice: "0x1", contractAddress: null, type: "0x0" },
      };
      return hash;
    },
    /// The court's final ruling: the only fully funded list wins whatever it is.
    rule(ruling) {
      const ses = cur(state);
      const final = state.shadow === MAX ? ruling : state.shadow + 1n;
      if (final > 0n) approve(state, ses, ses.lists[Number(final) - 1]);
      next(state, ses, final);
      state.dispute = null;
      return final;
    },
    /// The same, sent as the court's executeRuling: the governor's Ruling event, from a transaction to the court.
    enforce(disputeId, ruling) {
      const final = state.rule(ruling);
      const log = { address: state.address, topics: encodeEventTopics({ abi: eventAbi, eventName: "Ruling", args: { _arbitrator: KL, _disputeID: disputeId } }), data: encodeAbiParameters([{ type: "uint256" }], [final]), blockNumber: hex(state.number), transactionHash: ZERO32, transactionIndex: "0x0", logIndex: "0x0", blockHash: ZERO32, removed: false };
      return state.send({ from: D, to: KL, value: 0n, data: `0x8bb04875${disputeId.toString(16).padStart(64, "0")}` }, { logs: [log] });
    },
  });
}

// ---------------------------------------------------------------------------
// Web services
// ---------------------------------------------------------------------------
const VOTE = "0xb4baf527fbb6a2ccdd578751eecee1c92996a280adfa79d54421f8941d5a5aad";
const REJECTED = "0x57853565aa27e14788f9533e9b788b20473b4e81711a16bef0b7210e3fa8a900";
const LATE = `0x${"1".repeat(64)}`;
const FOREIGN = `0x${"2".repeat(64)}`;
const RANKED = `0x${"3".repeat(64)}`;
const vote = (id, extra) => ({ id, title: `Vote ${id.slice(0, 6)}`, state: "closed", end: Number(START - 10n * DAY), type: "basic", choices: ["For", "Against", "Abstain"], scores: [7_978_571.05, 0, 0], scores_state: "final", space: { id: "kleros.eth" }, body: "Set the minimum stake of court 22 to 1,900 PNK.", ...extra });
const VOTES = [
  vote(VOTE, { title: "KIP-80: Parameter Updates" }),
  vote(REJECTED, { title: "KIP-81: Sale", choices: ["Yes, approve the proposal", "No, rework the Proposal"], scores: [55_880_628, 56_565_180] }),
  vote(LATE, { title: "KIP-99: Late", end: Number(START) }),
  vote(FOREIGN, { title: "Other DAO", space: { id: "other.eth" } }),
  vote(RANKED, { title: "Ranked", type: "ranked-choice" }),
];
/// What the stubbed services answer. `null` for a service: it fails with HTTP 500.
const defaultWeb = () => ({ votes: VOTES, abis: haveDeps ? { [KL]: { name: "KlerosLiquid", abi: klAbi }, [PNK]: { name: "Pinakion", abi: pnkAbi } } : {}, names: {}, logs: undefined, seen: [] });
function webFetch(web, realFetch) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  return async (input, init) => {
    const url = new URL(String(input?.url ?? input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    web.seen.push({ url: url.href, body: init?.body });
    if (url.host === "hub.snapshot.org") {
      if (!web.votes) return reply({}, 500);
      const { query, variables } = JSON.parse(init.body);
      if (/proposal\(id/.test(query)) return reply({ data: { proposal: web.votes.find((one) => one.id === variables.id) ?? null } });
      if (variables.ids) return reply({ data: { proposals: web.votes.filter((one) => variables.ids.includes(one.id)) } });
      return reply({ data: { proposals: web.votes.filter((one) => one.space.id === variables.space && one.end < variables.end).slice(0, variables.first) } });
    }
    if (url.host === "sourcify.dev") {
      if (!web.abis) return reply({}, 500);
      const known = web.abis[getAddress(url.pathname.split("/").at(-1))];
      return known ? reply({ abi: known.abi, compilation: { name: known.name }, proxyResolution: { isProxy: false } }) : reply({}, 404);
    }
    if (url.host === "api.4byte.sourcify.dev") { const selector = url.searchParams.get("function"); return reply({ result: { function: { [selector]: (web.names[selector] ?? []).map((name) => ({ name })) } } }); }
    if (url.host === "eth.blockscout.com") return web.logs ? reply({ result: web.logs }) : reply({}, 500);
    throw new Error(`test: unexpected request to ${url.host}`);
  };
}

// ---------------------------------------------------------------------------
// Running the helper
// ---------------------------------------------------------------------------
let helper;
let queue = Promise.resolve();
const finish = (code, stdout, stderr) => {
  let json;
  try { json = JSON.parse(stdout); } catch { json = undefined; }
  return { code, stdout, stderr, out: `${stdout}\n${stderr}`, json };
};
function cli(args, web = defaultWeb()) {
  const result = queue.then(async () => {
    let stdout = "";
    let stderr = "";
    const { log, error } = console;
    const realFetch = globalThis.fetch;
    console.log = (...parts) => { stdout += `${parts.join(" ")}\n`; };
    console.error = (...parts) => { stderr += `${parts.join(" ")}\n`; };
    globalThis.fetch = webFetch(web, realFetch);
    try { return finish(await helper.main(args), stdout, stderr); } finally { Object.assign(console, { log, error }); globalThis.fetch = realFetch; }
  });
  queue = result.catch(() => {});
  return result;
}

describe("kleros-v1-governor on-chain behaviour (stubbed RPC)", { skip: skipReason }, () => {
  let stub;
  let dir;
  before(async () => {
    const { tsImport } = require(path.join(scriptsDir, "node_modules", "tsx", "dist", "esm", "api", "index.cjs"));
    helper = await tsImport(script, __filename);
    stub = await startRpcStub();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "v1g-"));
  });
  after(async () => {
    await stub?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  const urls = new WeakMap();
  const rpcFor = (model) => urls.get(model) ?? urls.set(model, stub.url(model)).get(model);
  const titleLog = (id, title) => ({ data: encodeAbiParameters([{ type: "string" }], [title]), topics: encodeEventTopics({ abi: eventAbi, eventName: "ListSubmitted", args: { _listID: BigInt(id), _submitter: A, _session: 1n } }) });
  const run = (model, args, web = defaultWeb()) => cli([...args, "--governor", "kleros", "--rpc-url", rpcFor(model)], { ...web, logs: web.logs ?? model.subs.map((row, id) => titleLog(id, row.description)) });
  const ok = async (model, args, web) => { const r = await run(model, args, web); assert.equal(r.code, 0, r.out); assert.equal(r.json.ok, true); return r.json; };
  const blocked = async (model, args, pattern, web) => {
    const r = await run(model, args, web);
    assert.equal(r.code, 2, r.out);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.transaction ?? null, null, "nothing to sign when blocked");
    assert.match(r.json.blocking.join(" | "), pattern);
    if ("nextStep" in r.json) assert.match(r.json.nextStep, /^BLOCKED: do not ask for approval/);
    return r.json;
  };
  // A review asks for approval; the run with its fingerprint is the one to send; any other fingerprint blocks.
  const confirmed = async (model, args) => {
    const review = await ok(model, args);
    assert.match(review.nextStep, new RegExp(`ask for explicit approval\\. Only on approval, run the same command again with --expect ${review.fingerprint}`));
    const approved = await ok(model, [...args, "--expect", review.fingerprint]);
    assert.match(approved.nextStep, /^APPROVED: this is the transaction the user approved/);
    assert.deepEqual(approved.transaction, review.transaction);
    await blocked(model, [...args, "--expect", "0x0000000000000000"], /not what was approved/);
    return approved;
  };
  const fails = async (model, args, kind, pattern, web) => { const r = await run(model, args, web); assert.equal(r.code, 1, r.out); assert.equal(r.json.kind, kind, r.out); assert.match(r.json.error, pattern); return r; };
  const listFile = (transactions) => { const file = path.join(dir, `${crypto.randomUUID()}.json`); fs.writeFileSync(file, JSON.stringify({ transactions })); return file; };
  const minStake = (court, stake, extra = {}) => ({ title: `Court ${court}`, proposal: VOTE, to: KL, function: "changeSubcourtMinStake(uint96 _subcourtID, uint256 _minStake)", args: [String(court), String(stake)], ...extra });
  const live = (extra = {}) => governor({ contracts: { [KL]: {}, [PNK]: {} }, ...extra });
  const submitted = async (model, transactions, from) => model.send((await ok(model, transactions ? ["submit", "--list-file", listFile(transactions), "--from", from] : ["submit", "--empty", "--from", from])).transaction);
  // A list sent without this helper, as anyone can: none of its checks stop it.
  const sentRaw = (model, transactions, from) => {
    const calls = helper.sortCalls(helper.parseListFile(fs.readFileSync(listFile(transactions), "utf8")));
    model.send({ from, to: GOV, value: String(model.base + model.arbitrationCost), data: encodeFunctionData({ abi, functionName: "submitList", args: helper.submitListArgs(calls) }) });
  };

  // ---- identity ------------------------------------------------------------
  it("acts only on a known governor, on its own network, running the verified code", async () => {
    const model = live();
    let r = await cli(["status", "--governor", GOV.replace("e5", "e6"), "--rpc-url", rpcFor(model)]);
    assert.equal(r.code, 64);
    assert.match(r.json.error, /unknown --governor/);
    r = await cli(["status", "--governor", GOV.toLowerCase(), "--rpc-url", rpcFor(model)]);
    assert.equal(r.code, 0, "the contract's address is accepted too");
    r = await cli(["status", "--governor", "fork-dao", "--rpc-url", rpcFor(model)]);
    assert.equal(r.json.kind, "input");
    assert.match(r.json.error, /Fork DAO governor is on Gnosis \(chain 100\), but --rpc-url serves chain 1/);
    await fails(live({ code: "0x" }), ["status"], "input", /no contract at the Kleros DAO governor/);
    await fails(live({ code: `${CODE.kleros.slice(0, -2)}00` }), ["status"], "input", /not the code this skill was verified against/);
    const poh = governor({ address: POH, code: CODE.poh });
    r = await cli(["status", "--governor", "poh", "--rpc-url", rpcFor(poh)]);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.json.governor.address, POH);
  });

  // ---- status --------------------------------------------------------------
  it("status: the session, its deadlines and the deposit, read live", async () => {
    const s = await ok(live(), ["status"]);
    assert.equal(s.session.stage, "submission");
    assert.equal(s.session.startedAt, new Date(Number(START) * 1000).toISOString().replace(".000Z", "Z"));
    assert.equal(s.session.secondsLeft, String(626_400n - DAY));
    assert.equal(s.session.withdrawSeconds, "3600");
    assert.match((await run(live(), ["status", "--human"])).stdout, /Withdrawing: a submitter can take a list back for 3600 s after submitting it, and not after /);
    assert.deepEqual([s.deposit.total.amount, s.deposit.base.amount, s.deposit.arbitrationCost.amount, s.deposit.court, s.deposit.jurors], ["4.23", "4.1", "0.13", "4", "5"]);
    const changed = await ok(live({ base: E18, arbitrationCost: 2n * E18 }), ["status"]);
    assert.equal(changed.deposit.total.amount, "3", "no amount is hard-coded");
    const closing = await ok(live({ now: START + 626_401n }), ["status"]);
    assert.equal(closing.session.stage, "closing");
    assert.match(closing.possibleNow.join(), /close: anyone can call it\. It only opens a new session/);
    const last = await ok(live({ now: START + 626_400n }), ["status"]);
    assert.equal(last.session.stage, "submission", "the last second still accepts a list");
  });

  // ---- a whole session -----------------------------------------------------
  it("a session with a court case: submit, oppose, withdraw, close, appeals, execute, claim", async () => {
    const model = live();
    await blocked(model, ["close", "--from", D], /open until/);
    await submitted(model, [minStake(22, 1900n * E18), minStake(5, 700n * E18), minStake(9, 100n * E18)], A);
    assert.equal(model.subs[0].description.split(",").length, 3);
    assert.equal(cur(model).offset, DAY, "the first list extends the period");
    await blocked(model, ["submit", "--list-file", listFile([minStake(9, 100n * E18), minStake(22, 1900n * E18), minStake(5, 700n * E18)]), "--from", B], /List 0 in this session is already exactly this list/);

    await submitted(model, null, B); // list 1, empty
    await submitted(model, [minStake(22, 1901n * E18)], C); // list 2
    await blocked(model, ["submit", "--empty", "--from", D], /List 1 in this session is already exactly this list/);
    // Withdrawing list 0 moves list 2 into its position: the next withdrawal must follow it.
    await blocked(model, ["withdraw", "--list", "0", "--from", B], /only that address can withdraw it/);
    model.send((await confirmed(model, ["withdraw", "--list", "0", "--from", A])).transaction);
    assert.deepEqual(cur(model).lists, [2n, 1n]);
    const back = await ok(model, ["withdraw", "--list", "1", "--from", B]);
    assert.equal(decodeFunctionData({ abi, data: back.transaction.data }).args[0], 1n, "list 1 is now at position 1");
    const moved = await ok(model, ["withdraw", "--list", "2", "--from", C]);
    assert.equal(decodeFunctionData({ abi, data: moved.transaction.data }).args[0], 0n, "list 2 took position 0: the contract takes positions, not list IDs");
    await submitted(model, [minStake(22, 1900n * E18), minStake(5, 700n * E18), minStake(9, 100n * E18)], A); // list 3
    model.now += 3_601n;
    await blocked(model, ["withdraw", "--list", "3", "--from", A], /could be withdrawn until/);
    await fails(model, ["withdraw", "--list", "0", "--from", A], "input", /list 0 is not in the current session/);

    model.now = START + 626_400n + cur(model).offset + 1n;
    await blocked(model, ["submit", "--list-file", listFile([minStake(1, 1n)]), "--from", D], /No list can be added to this session any more/);
    const close = await confirmed(model, ["close", "--from", D]);
    assert.match(close.effect, /3 lists \(2, 1, 3\): a court case is created in court 4 with 5 jurors/);
    let receipt = await ok(model, ["receipt", "--tx", model.send(close.transaction)]);
    assert.deepEqual(receipt.effect, { disputeId: "1689", session: "1" });
    await blocked(model, ["close", "--from", D], /is in court/);
    await blocked(model, ["fund-appeal", "--list", "3", "--from", D], /not in its appeal period/);
    assert.match((await ok(model, ["status"])).courtNote, /^The jurors have not ruled yet\. When their vote ends, someone has to send passPeriod\(1689\) to the court contract 0x[0-9a-fA-F]{40} \(anyone can, often a keeper bot\); then appeals can be funded\.$/);

    model.dispute = { status: 1, ruling: 3n, start: model.now, end: model.now + 1000n }; // list 3 (position 2) leads
    const s = await ok(model, ["status"]);
    assert.deepEqual(s.dispute.appeal.sides.map((one) => [one.listId, one.side, one.required]), [["2", "loser", "858000000000000000"], ["1", "loser", "858000000000000000"], ["3", "winner", "572000000000000000"]]);
    assert.match((await run(model, ["fund-appeal", "--list", "2", "--from", D, "--amount", "0.1", "--human"])).stdout, /In the transaction, list 2 is 0: the contract counts the session's lists from 0\./);
    model.appealCost = (2n ** 256n - 2n) / 2n; // what the court answers when there is no higher instance
    await blocked(model, ["fund-appeal", "--list", "2", "--from", D, "--amount", "0.1"], /Dispute 1689 cannot be appealed again/);
    model.appealCost = 286n * E18 / 1000n;
    const part = await confirmed(model, ["fund-appeal", "--list", "2", "--from", D, "--amount", "0.1"]);
    assert.match(part.effect, /partial payment: 0\.758 ETH will still be missing/);
    model.send(part.transaction);
    const rest = await ok(model, ["fund-appeal", "--list", "2", "--from", C]);
    assert.equal(rest.transaction.value, String(758n * E18 / 1000n));
    assert.match(rest.effect, /only fully funded list: if no other list is fully funded in time, it WINS/);
    model.send(rest.transaction);
    assert.equal((await ok(model, ["status"])).onlyFundedList, "2");
    await blocked(model, ["fund-appeal", "--list", "2", "--from", C], /already fully funded/);
    model.now += 500n;
    await blocked(model, ["fund-appeal", "--list", "1", "--from", B], /first half of the appeal period/);
    const second = await ok(model, ["fund-appeal", "--list", "3", "--from", A]);
    assert.match(second.effect, /second fully funded list: a new appeal round starts/);
    model.send(second.transaction);
    assert.equal(cur(model).rounds.length, 2);

    const enforced = model.enforce(1689n, 3n);
    receipt = await ok(model, ["receipt", "--tx", enforced]);
    assert.deepEqual(receipt.effect, { disputeId: "1689", ruling: "3", approvedList: "3" });
    assert.match((await run(model, ["receipt", "--tx", enforced, "--human"])).stdout, /The ruling of dispute 1689 was enforced: list 3 is approved/);
    const execution = await confirmed(model, ["execute", "--list", "3", "--from", D]);
    assert.deepEqual(execution.outcome.map((one) => one.ok), [true, true, true]);
    assert.match((await run(model, ["list", "--list", "3", "--human"])).stdout, /LIST 3 by 0x[0-9a-fA-F]{40}, submitted \S+: approved \S+; 0 of 3 calls executed; the rest can be executed until /);
    const executed = model.send(execution.transaction);
    receipt = await ok(model, ["receipt", "--tx", executed]);
    assert.deepEqual(receipt.effect, { list: "3", executed: [0, 1, 2], notExecuted: [] });
    assert.match((await run(model, ["list", "--list", "3", "--human"])).stdout, /: approved \S+; all 3 calls were executed: nothing is left to run/);
    assert.match((await run(model, ["receipt", "--tx", executed, "--human"])).stdout, /List 3 as it stands now, which counts calls run by other transactions too: calls 0, 1, 2 executed; nothing left to execute in this range\./);
    await blocked(model, ["execute", "--list", "3", "--from", D], /already executed/);
    await blocked(model, ["execute", "--list", "2", "--from", D], /List 2 is not approved/);

    const claim = await confirmed(model, ["claim", "--session", "1", "--from", D, "--beneficiary", A]);
    assert.equal(claim.payments[0].reward.amount, "1.144", "both sides' payments minus the appeal cost");
    const claimed = model.send(claim.transaction);
    assert.match((await run(model, ["receipt", "--tx", claimed, "--human"])).stdout, /Claim done for 0x[0-9a-fA-F]{40}: session 1, round 0, list 3\. Nothing is left to claim there\./);
    assert.equal((await ok(model, ["receipt", "--tx", claimed])).effect.list, "3");
    assert.deepEqual(model.paidOut, { who: A, reward: 1_144_000_000_000_000_000n }, "printed reward = what the contract pays");
    await blocked(model, ["claim", "--session", "1", "--from", A], /nothing to claim in session 1\./);
    await blocked(model, ["claim", "--session", "1", "--from", C], /its payments backed a list that lost/);
    await blocked(model, ["claim", "--session", "2", "--from", A], /not resolved yet/);
  });

  it("a ruling of 0 approves nothing, and its receipt says so", async () => {
    const model = live();
    await submitted(model, [minStake(5, 700n * E18)], C);
    model.now = START + 626_401n + cur(model).offset;
    model.send((await ok(model, ["close", "--from", D])).transaction); // list 0 approved in an earlier session
    const start = model.now;
    await submitted(model, null, A);
    await submitted(model, [minStake(22, 1900n * E18)], B);
    model.now = start + 626_401n + cur(model).offset;
    model.send((await ok(model, ["close", "--from", D])).transaction);
    model.dispute = { status: 2, ruling: 0n, start: model.now, end: model.now };
    assert.match((await ok(model, ["status"])).courtNote, /sends executeRuling\(1689\) to the court contract 0x[0-9a-fA-F]{40}\. Anyone can.*Then no list is approved, and a new session opens\./);
    const enforced = model.enforce(1689n, 0n);
    assert.deepEqual((await ok(model, ["receipt", "--tx", enforced])).effect, { disputeId: "1689", ruling: "0", approvedList: null });
    assert.match((await run(model, ["receipt", "--tx", enforced, "--human"])).stdout, /ruling 0, no list is approved\. The deposits, minus the court's cost, stay in the governor/);
    await blocked(model, ["receipt", "--tx", model.send({ from: D, to: KL, value: 0n, data: "0x8bb04875" })], /not a direct call to one of the Kleros DAO governor's functions that this helper prepares, nor a ruling enforced on it/);
  });

  it("the only fully funded list wins against the ruling, and partial payments come back", async () => {
    const model = live();
    await submitted(model, null, A);
    await submitted(model, [minStake(22, 1900n * E18)], B);
    model.now = START + 626_401n + cur(model).offset;
    model.send((await ok(model, ["close", "--from", D])).transaction);
    model.dispute = { status: 1, ruling: 1n, start: model.now, end: model.now + 1000n };
    model.send((await ok(model, ["fund-appeal", "--list", "1", "--from", C])).transaction);
    const funded = model.send((await ok(model, ["fund-appeal", "--list", "0", "--from", A, "--amount", "0.01"])).transaction);
    const nothing = model.send({ from: D, to: GOV, value: 0n, data: encodeFunctionData({ abi, functionName: "fundAppeal", args: [0n] }) });
    assert.match((await run(model, ["receipt", "--tx", nothing, "--human"])).stdout, /in session 1, the one this transaction paid into: none: this transaction added nothing to the appeal\./);
    model.now = model.dispute.end;
    assert.match((await ok(model, ["status"])).courtNote, /passPeriod\(1689\) and then executeRuling\(1689\) to the court contract .*Then list 1 is approved, as the only list that fully funded its appeal/);
    model.dispute.status = 2;
    assert.match((await ok(model, ["status"])).courtNote, /sends executeRuling\(1689\) to/);
    assert.equal((await ok(model, ["receipt", "--tx", model.enforce(1689n, 1n)])).effect.approvedList, "1", "the only fully funded list, against the jurors");
    assert.equal((await ok(model, ["list", "--list", "1"])).list.approved, true);
    const paidInto = /Appeal payments of 0x[0-9a-fA-F]{40} in session 1, the one this transaction paid into: /;
    const paidLine = new RegExp(paidInto.source + "round 0, list 0: 0\\.01 ETH\\.");
    assert.match((await run(model, ["receipt", "--tx", funded, "--human"])).stdout, paidLine, "the next session has no list yet");
    await submitted(model, null, B); // two lists in the next session, after the payment
    await submitted(model, [minStake(9, 100n * E18)], C);
    assert.match((await run(model, ["receipt", "--tx", funded, "--human"])).stdout, paidLine, "the next session has two lists");
    for (const [who, amount] of [[C, "0.858"], [A, "0.01"]]) {
      const claim = await ok(model, ["claim", "--session", "1", "--from", who]);
      assert.equal(claim.payments[0].reward.amount, amount);
      model.send(claim.transaction);
      assert.equal(model.paidOut.reward, BigInt(claim.payments[0].reward.wei));
    }
    assert.match((await run(model, ["receipt", "--tx", funded, "--human"])).stdout, new RegExp(paidInto.source + "none left, they were claimed since\\."));
  });

  it("closing with no list opens a session; with one list it approves it", async () => {
    const model = live({ now: START + 626_401n });
    await blocked(model, ["submit", "--empty", "--from", A], /run close first, which opens a new session/);
    let receipt = await ok(model, ["receipt", "--tx", model.send((await ok(model, ["close", "--from", A])).transaction)]);
    assert.deepEqual(receipt.effect, { approvedList: null });
    await submitted(model, [minStake(22, 1900n * E18)], A);
    model.now += 626_401n;
    const close = await ok(model, ["close", "--from", B]);
    assert.match(close.effect, /List 0 is the only one: it is APPROVED with no court case/);
    receipt = await ok(model, ["receipt", "--tx", model.send(close.transaction)]);
    assert.deepEqual(receipt.effect, { approvedList: "0" });
    assert.match((await ok(model, ["status"])).possibleNow.join(), /execute --list 0: 1 of 1 approved calls not executed/);
  });

  // ---- submit --------------------------------------------------------------
  it("submit checks every vote behind the calls", async () => {
    const model = live();
    const submit = (transactions, ...extra) => ["submit", "--list-file", listFile(transactions), "--from", A, ...extra];
    const good = await ok(model, submit([minStake(22, 1900n * E18)]));
    assert.equal(good.votes[0].winningChoice, "For");
    await blocked(model, submit([minStake(22, 1n, { proposal: undefined })]), /No Snapshot vote is named for: "Court 22"/);
    await blocked(model, submit([minStake(22, 1n, { proposal: REJECTED })]), /was not accepted: "No, rework the Proposal" won/);
    await blocked(model, submit([minStake(22, 1n, { proposal: LATE })]), /not before this session started.*it belongs to the next session/);
    await blocked(model, submit([minStake(22, 1n, { proposal: FOREIGN })]), /belongs to the Snapshot space other\.eth, not kleros\.eth/);
    await blocked(model, submit([minStake(22, 1n, { proposal: `0x${"9".repeat(64)}` })]), /Snapshot has no proposal/);
    // A result the helper cannot read blocks until the user confirms that vote by hand.
    await blocked(model, submit([minStake(22, 1n, { proposal: RANKED })]), /is of type ranked-choice, which this helper does not count: read its result yourself\. Only if the user confirms .* --accept-vote 0x3{64}/);
    const ranked = await ok(model, submit([minStake(22, 1n, { proposal: RANKED })], "--accept-vote", RANKED));
    assert.match(ranked.warnings.join(), /is of type ranked-choice.*accepted by hand with --accept-vote/);
    await blocked(model, submit([minStake(22, 1n)], "--accept-vote", RANKED), /--accept-vote names 0x3{64}, which no call of this list names/);
    await blocked(model, submit([minStake(22, 1n, { proposal: REJECTED })], "--accept-vote", REJECTED), /was not accepted/);
    const skipped = await ok(model, submit([minStake(22, 1n, { proposal: undefined })], "--skip-vote-check"));
    assert.match(skipped.warnings.join(), /votes were NOT checked/);
    await fails(model, submit([minStake(22, 1n)]), "network", /Snapshot could not be read .*says nothing about the votes/, { ...defaultWeb(), votes: null });
  });

  it("submit blocks failing calls, duplicates, poor or unpayable wallets, and a changed transaction", async () => {
    const broke = getAddress(`0x${"e".repeat(40)}`);
    const model = live({ contracts: { [KL]: {}, [SAFE]: { receives: false } }, wallets: { [broke]: E18, [D]: 423n * E18 / 100n }, needs: (call) => ({ ok: !call.data.endsWith("01"), reason: "execution reverted: too low" }) });
    const file = listFile([minStake(22, 1n), minStake(5, 700n * E18)]);
    await blocked(model, ["submit", "--list-file", file, "--from", A], /"Court 22": it fails \("execution reverted: too low"\)\) would fail when the governor runs the list in this order/);
    assert.match((await ok(model, ["submit", "--list-file", file, "--from", A, "--allow-failing-calls"])).warnings.join(), /would fail/);
    await blocked(model, ["submit", "--list-file", listFile([minStake(5, 700n * E18), minStake(5, 700n * E18)]), "--from", A], /holds the same call twice/);
    await blocked(model, ["submit", "--list-file", listFile([{ title: "pay", proposal: VOTE, to: D, value: String(3n * E18), data: "0x" }]), "--from", A], /sends 3 ETH, more than the 2 ETH the governor can spend then/);
    await blocked(model, ["submit", "--list-file", listFile([{ title: "pay", proposal: VOTE, to: D, value: String(E18), data: "0x02c891c5" }]), "--from", A], /sends data to 0xDDdD\S+, where there is no contract on Ethereum: the data would do nothing, though the money would still be sent/);
    await blocked(model, ["submit", "--empty", "--from", SAFE], /contract wallet that cannot receive a plain transfer within 2,300 gas/);
    await blocked(model, ["submit", "--empty", "--from", broke], /would fail from .*balance 1 ETH, value 4\.23 ETH/);
    await blocked(model, ["submit", "--empty", "--from", D], /holds 4\.23 ETH, less than the value plus the estimated gas fee/);
    const first = await confirmed(model, ["submit", "--empty", "--from", A]);
    assert.match(first.nextStep, /run receipt --tx <hash> --session 1\./, "a submit's receipt checks the session it went into");
    const failing = await ok(model, ["submit", "--list-file", file, "--from", A, "--allow-failing-calls"]);
    await blocked(model, ["submit", "--list-file", file, "--from", A, "--allow-failing-calls", "--skip-vote-check", "--expect", failing.fingerprint], /not what was approved/);
    model.arbitrationCost *= 2n;
    const changed = await run(model, ["submit", "--empty", "--from", A, "--expect", first.fingerprint]);
    assert.equal(changed.code, 2);
    assert.match(changed.json.blocking.join(), /not what was approved/);
    assert.equal(changed.json.transaction, null);
    // Same bytes, but another list joined the session: approving again is needed.
    const alone = await ok(model, ["submit", "--empty", "--from", A]);
    model.send((await ok(model, ["submit", "--list-file", listFile([minStake(5, 700n * E18)]), "--from", B])).transaction);
    await blocked(model, ["submit", "--empty", "--from", A, "--expect", alone.fingerprint], /not what was approved/);
    const contested = await ok(model, ["submit", "--empty", "--from", A]);
    assert.equal(contested.transaction.data, alone.transaction.data);
    assert.equal(contested.transaction.value, String(model.base + model.arbitrationCost), "wei, as a wallet takes it");
  });

  it("money sent by earlier calls counts against later ones", async () => {
    const model = live();
    const pay = (to) => ({ title: `pay ${to.slice(0, 4)}`, proposal: VOTE, to, value: String(15n * E18 / 10n), data: "0x" });
    const r = await blocked(model, ["submit", "--list-file", listFile([pay(C), pay(D)]), "--from", A], /more than the 0\.5 ETH the governor can spend then/);
    assert.deepEqual(r.simulation.map((one) => one.ok), [true, false]);
  });

  it("submit: a late transaction that lands in the next session is caught by its receipt", async () => {
    const model = live();
    model.now = START + 626_400n - 300n;
    const late = await ok(model, ["submit", "--empty", "--from", A]);
    assert.match(late.warnings.join(), /Only 300 s are left to submit\. Cancel the transaction if it is still pending at .*goes into the next session if someone closes this one first/);
    model.now = START + 626_401n;
    model.send((await ok(model, ["close", "--from", B])).transaction); // nothing submitted: a new session opens
    const landed = model.send(late.transaction);
    await blocked(model, ["receipt", "--tx", landed, "--session", "1"], /List 0 went into session 2, not session 1 that was reviewed.*withdraw --list 0/);
    assert.equal((await ok(model, ["receipt", "--tx", landed, "--session", "2"])).effect.session, "2");
  });

  it("reads the governor, the lists and the simulation at one block", async () => {
    const model = live();
    await submitted(model, [minStake(22, 1900n * E18)], A);
    model.requests.length = 0;
    await ok(model, ["submit", "--list-file", listFile([minStake(5, 1n)]), "--from", B]);
    const at = `0x${model.number.toString(16)}`;
    const reads = model.requests.filter((r) => (r.method === "eth_call" && getAddress(r.params[0].to) !== B) || r.method === "eth_simulateV1");
    assert.ok(reads.length > 10);
    assert.deepEqual([...new Set(reads.map((r) => r.params[1]))], [at], "every read names the block read first");
  });

  it("transactions stop when the governor's arbitrator is not the verified one", async () => {
    const model = live({ arbitrator: getAddress(`0x${"ab".repeat(20)}`) });
    assert.match((await ok(model, ["status"])).warnings.join(), /now uses arbitrator 0x(ab){20}/i);
    await blocked(model, ["submit", "--empty", "--from", A], /arbitrator is not the one this skill was verified against/);
  });

  it("warns about a wallet that may not receive the governor's transfer", async () => {
    const model = live({ nonces: { [A]: 0n } });
    assert.match((await ok(model, ["submit", "--empty", "--from", A])).warnings.join(), /has no code and has never sent a transaction\. If it is a smart account that is not deployed yet/);
    assert.doesNotMatch((await ok(model, ["submit", "--empty", "--from", B])).warnings.join(), /never sent a transaction/);
  });

  it("close shows the marks of the list it would approve", async () => {
    const model = live();
    sentRaw(model, [{ title: "KIP-80", to: PNK, function: "changeController(address)", args: [C] }], C);
    model.now = START + 626_401n + cur(model).offset;
    const close = await confirmed(model, ["close", "--from", D]);
    assert.match(close.effect, /List 0 is the only one: it is APPROVED/);
    assert.match(close.warnings.join(), /List 0, call 0 \("KIP-80"\): CONTROL: changeController can change who controls/);
  });

  // ---- list ----------------------------------------------------------------
  it("list decodes calls, the call inside a call, and flags control handed to the submitter", async () => {
    const model = live();
    const grab = encodeFunctionData({ abi: klAbi, functionName: "executeGovernorProposal", args: [PNK, 0n, encodeFunctionData({ abi: pnkAbi, functionName: "changeController", args: [C] })] });
    const unknown = `0x12345678${"0".repeat(64)}`;
    const guess = encodeFunctionData({ abi: parseAbi(["function setThing(uint256 _x)"]), functionName: "setThing", args: [7n] });
    const other = getAddress(`0x${"77".repeat(20)}`);
    model.contracts[other] = {};
    const web = defaultWeb();
    web.names = { [guess.slice(0, 10)]: ["setThing(uint256)"] };
    const file = listFile([{ title: "KIP-80", to: KL, data: grab }, { title: "odd", to: other, data: unknown }, { title: "guess", to: other, data: guess }, { title: "nothing there", to: D, data: unknown }, { title: "pay", to: PNK, function: "transfer(address,uint256)", args: [D, String(5n * E18)] }]);
    await blocked(model, ["submit", "--list-file", file, "--from", C, "--skip-vote-check"], /Call \d \("nothing there"\) sends data to 0xDDdD\S+, where there is no contract on Ethereum: the data would do nothing\. A vote that a multisig/, web);
    sentRaw(model, JSON.parse(fs.readFileSync(file, "utf8")).transactions, C);
    const { calls } = await ok(model, ["list", "--list", "0"], web);
    const find = (data, to = null) => calls.find((call) => call.data === data && (!to || call.to === to));
    const wrapper = find(grab);
    assert.equal(wrapper.decoded.name, "executeGovernorProposal");
    assert.deepEqual([wrapper.inner[0].to, wrapper.inner[0].toName, wrapper.inner[0].decoded.signature, wrapper.inner[0].decoded.args[0].value], [PNK, "Pinakion", "changeController(address)", C]);
    assert.match(wrapper.warnings.join(" | "), /Inner call: CONTROL: changeController can change who controls 0x93ED.*Inner call: The list's own submitter/);
    assert.match(find(unknown, other).warnings.join(), /could not be decoded/);
    assert.match(find(guess).warnings.join(), /a guess from its selector: the target's source is not verified/);
    assert.match(find(unknown, D).warnings.join(), /no contract at the target/);
    assert.equal(calls.find((call) => call.to === PNK).amount, '5 tokens with symbol "PNK"');
  });

  it("list flags money sent anywhere, padded inner calls and calls to the governor's own functions", async () => {
    const model = live({ funds: 50n * E18 });
    const takeover = encodeFunctionData({ abi: pnkAbi, functionName: "changeController", args: [B] });
    const wrap = (to, value, data) => encodeFunctionData({ abi: klAbi, functionName: "executeGovernorProposal", args: [to, value, data] });
    const own = encodeFunctionData({ abi, functionName: "executeTransactionList", args: [0n, 0n, 0n] });
    const file = listFile([
      { title: "noise", to: D, data: "0x12345678", value: String(E18) }, { title: "plain", to: B, data: "0x", value: String(2n * E18) },
      { title: "padded", to: KL, data: wrap(PNK, 0n, `${takeover}00`) }, { title: "inner payment", to: KL, data: wrap(B, 3n * E18, "0x") },
      { title: "unreadable", to: KL, data: wrap(KL, 0n, "0xdeadbeef00") }, { title: "own", to: GOV, data: own },
      { title: "tokens", to: PNK, function: "transfer(address,uint256)", args: [B, String(7n * E18)] }, { title: "rules", to: GOV, function: "changeSubmissionTimeout(uint256)", args: ["1"] },
    ]);
    sentRaw(model, JSON.parse(fs.readFileSync(file, "utf8")).transactions, C);
    const { calls } = await ok(model, ["list", "--list", "0"]);
    const notes = (title) => calls.find((call) => call.title === title).warnings.join(" | ");
    assert.match(notes("noise"), /PAYMENT: sends 1 ETH of the governor's funds to 0xDDdD\S+, an address with no contract\. \| There is no contract at the target on Ethereum now: the data does nothing today, but code can be put at that address/);
    assert.doesNotMatch(notes("noise"), /succeeds and does nothing/);
    assert.match(notes("plain"), /PAYMENT: sends 2 ETH of the governor's funds to 0xbBbB/);
    assert.match(notes("padded"), /Inner call: MALFORMED.*Inner call: CONTROL: changeController can change who controls 0x93ED\S+ \(to 0xbBbB/);
    assert.match(notes("inner payment"), /Inner call: PAYMENT: can send 3 ETH to 0xbBbB/);
    assert.match(notes("unreadable"), /An argument holds 5 bytes that the helper cannot read as a call to 0x988b\S+: settings, a message or a hidden call/);
    assert.match(notes("tokens"), /MONEY: transfer can move or create tokens or funds \(7 tokens with symbol "PNK"\), with 0xbBbB/);
    assert.match(notes("rules"), /GOVERNOR: changeSubmissionTimeout changes the rules of this governor itself/);
    assert.match(notes("own"), /The governor would call its own executeTransactionList, which acts on its sessions and money/);
    const typo = { title: "typo", to: GOV, function: "changeWithdrawTimeOut(uint256)", args: ["900"] };
    await blocked(model, ["submit", "--list-file", listFile([typo]), "--from", A, "--skip-vote-check"], /Call 0 \("typo"\) targets the governor with a function it does not have: the contract would accept the call and do nothing/);
  });

  it("list marks settings and delegatecalls, also on a guessed name", async () => {
    const model = live();
    const safe = getAddress(`0x${"5b".repeat(20)}`);
    model.contracts[safe] = {};
    const exec = parseAbi(["function execTransactionFromModule(address to, uint256 value, bytes data, uint8 operation) returns (bool)"]);
    const rng = parseAbi(["function changeRNGenerator(address _RNGenerator)"]);
    const viaSafe = (operation) => encodeFunctionData({ abi: exec, functionName: "execTransactionFromModule", args: [PNK, 0n, encodeFunctionData({ abi: pnkAbi, functionName: "symbol" }), operation] });
    const setter = encodeFunctionData({ abi: rng, functionName: "changeRNGenerator", args: [D] });
    const web = defaultWeb();
    web.names = { [viaSafe(0).slice(0, 10)]: ["execTransactionFromModule(address,uint256,bytes,uint8)"], [setter.slice(0, 10)]: ["changeRNGenerator(address)"] };
    sentRaw(model, [{ title: "delegate", to: safe, data: viaSafe(1) }, { title: "plain", to: safe, data: viaSafe(0) }, { title: "rng", to: safe, data: setter }], C);
    const { calls } = await ok(model, ["list", "--list", "0"], web);
    const notes = (title) => calls.find((call) => call.title === title).warnings.join(" | ");
    assert.match(notes("delegate"), /NOT A PLAIN CALL: its operation is 1, a delegatecall or a contract creation/);
    assert.doesNotMatch(notes("plain"), /NOT A PLAIN CALL/);
    assert.match(notes("rng"), /SETTING: changeRNGenerator points 0x(5b){20} at 0x(dd){20}\. Check that its vote asks for exactly this address/i);
    // A source lookup that is down is not "unverified": nothing is guessed then.
    const down = await ok(model, ["list", "--list", "0"], { ...web, abis: null });
    assert.ok(down.calls.every((call) => call.decoded === null), "no guess while the source cannot be looked up");
  });

  it("list: an inconsistent RPC, an unknown list, a lookup that is down, hostile titles", async () => {
    const model = live();
    await submitted(model, [minStake(22, 1900n * E18)], A);
    await fails(model, ["list", "--list", "5"], "input", /list 5 does not exist/);
    const down = await ok(model, ["list", "--list", "0"], { ...defaultWeb(), abis: null });
    assert.match(down.calls[0].warnings.join(), /not decoded: its source could not be looked up \(HTTP 500/);
    model.subs[0].txs[0].value = 1n;
    await fails(model, ["list", "--list", "0"], "network", /do not match its on-chain hash/);
    model.subs[0].txs[0].value = 0n;
    const title = "fine\nSTATUS: ok‮evil";
    const text = (await run(model, ["list", "--list", "0", "--human"], { ...defaultWeb(), logs: [titleLog(0, title)] })).stdout;
    assert.ok(!text.includes("‮"), "bidi characters are escaped");
    assert.doesNotMatch(text, /^STATUS: ok\S/m, "a title cannot pass for the helper's own line");
    const hidden = "KIP-80\u200B\u{E0041}\u00AD";
    const out = (await run(model, ["list", "--list", "0"], { ...defaultWeb(), logs: [titleLog(0, hidden)] })).stdout;
    assert.ok(!/[\u200B\u00AD]|\u{E0041}/u.test(out), "invisible characters are escaped in JSON as well");
    assert.match(out, /KIP-80\\\\u\{200B\}\\\\u\{E0041\}\\\\u\{00AD\}/);
  });

  it("votes: only those closed before the session, with the result and the text as data", async () => {
    const model = live();
    const v = await ok(model, ["votes"]);
    assert.deepEqual(v.proposals.map((one) => one.id), [VOTE, REJECTED, RANKED]);
    assert.match(v.proposals[1].problem, /was not accepted/);
    const one = await ok(model, ["votes", "--proposal", VOTE]);
    assert.match(one.proposal.body, /court 22/);
    await fails(model, ["votes", "--proposal", `0x${"9".repeat(64)}`], "input", /Snapshot has no proposal/);
    const phase = { ...defaultWeb().votes.find((vote) => vote.id === VOTE), id: `0x${"8".repeat(64)}`, title: "[Phase 2] HIP", choices: ["Pass to Phase 3", "No"], scores: [2, 1] };
    const web = { ...defaultWeb(), votes: [phase] };
    assert.match((await run(model, ["votes", "--proposal", phase.id, "--human"], web)).stdout, /CANNOT back a call in this session: it approved nothing by itself/);
    await blocked(model, ["submit", "--list-file", listFile([minStake(22, 1n, { proposal: phase.id })]), "--from", A], /only sends it to another vote/, web);
    assert.match((await run(model, ["votes", "--proposal", RANKED, "--human"])).stdout, /CHECK: it is of type ranked-choice/);
  });

  it("older approved lists are not lost among newer ones", async () => {
    const model = await approvedModel([minStake(22, 1900n * E18)]);
    const closing = Object.keys(model.txs).at(-1);
    const row = (id) => ({ ...structuredClone(model.subs[0]), approved: false, submitter: D, hash: `0x${String(id).padStart(64, "0")}` });
    for (let id = 1; id <= 12; id += 1) model.subs.push(row(id));
    assert.equal((await ok(model, ["receipt", "--tx", closing])).effect.approvedList, "0");
    assert.match((await ok(model, ["status"])).possibleNow.join(), /execute --list 0: 1 of 1 approved calls not executed/);
    for (let id = 1; id <= 12; id += 1) Object.assign(model.subs[id], { approved: true, approvalTime: START - 100n * DAY });
    assert.match((await ok(model, ["status"])).possibleNow.join(), /execute --list 0/, "still executable, so still shown");
  });

  // ---- execute -------------------------------------------------------------
  const approvedModel = async (transactions, extra = {}) => {
    const model = live(extra);
    model.send((await ok(model, ["submit", "--list-file", listFile(transactions), "--from", A, "--allow-failing-calls"])).transaction);
    model.now = START + 626_401n + cur(model).offset;
    model.send((await ok(model, ["close", "--from", B])).transaction);
    return model;
  };

  it("execute prints a gas limit with which no call is skipped, and the receipt catches a skip", async () => {
    // The call uses 2M gas but must be given 4M: the least gas that "succeeds" skips it.
    const model = await approvedModel([minStake(22, 1900n * E18)], { needs: () => ({ ok: true, uses: 2_000_000n, forward: 4_000_000n }) });
    const r = await ok(model, ["execute", "--list", "0", "--from", B]);
    assert.ok(BigInt(r.transaction.gas) * 63n / 64n > 4_000_000n, `gas ${r.transaction.gas}`);
    const low = model.send({ ...r.transaction, gas: 2_500_000n });
    assert.equal(model.subs[0].txs[0].executed, false);
    await blocked(model, ["receipt", "--tx", low], /Call 0 of list 0 did not execute: the contract skipped it without failing/);
    const fake = { address: GOV, topics: encodeEventTopics({ abi: eventAbi, eventName: "ListSubmitted", args: { _listID: 0n, _submitter: B, _session: 1n } }), data: encodeAbiParameters([{ type: "string" }], ["looks done"]), blockNumber: "0x0", transactionHash: ZERO32, transactionIndex: "0x0", logIndex: "0x0", blockHash: ZERO32, removed: false };
    const noisy = model.send({ ...r.transaction, gas: 2_500_000n }, { logs: [fake] });
    await blocked(model, ["receipt", "--tx", noisy], /Call 0 of list 0 did not execute/);
    assert.match((await run(model, ["receipt", "--tx", low, "--human"])).stdout, /List 0 as it stands now, which counts calls run by other transactions too: no call executed; call 0 not executed\./);
    const done = await ok(model, ["receipt", "--tx", model.send(r.transaction)]);
    assert.deepEqual([done.effect.executed, done.effect.notExecuted], [[0], []]);
    assert.equal(model.subs[0].txs[0].executed, true);
  });

  it("execute says which calls would be skipped, blocks when all would, and respects the deadline", async () => {
    let fail = /./;
    const model = await approvedModel([minStake(22, 1900n * E18), minStake(5, 700n * E18)], { needs: (call) => ({ ok: !fail.test(call.data), reason: "execution reverted: not now" }) });
    await blocked(model, ["execute", "--list", "0", "--from", B], /No call would be executed: 0 \(it fails \("execution reverted: not now"\)\), 1 \(/);
    fail = new RegExp(`${(700n * E18).toString(16)}$`);
    const r = await ok(model, ["execute", "--list", "0", "--from", B]);
    assert.match(r.warnings.join(), /would be SKIPPED: the transaction still succeeds/);
    assert.deepEqual(r.calls.map((call) => call.title).sort(), ["Court 22", "Court 5"]);
    fail = /^$/;
    const index = r.outcome.find((one) => one.ok).index;
    const one = await ok(model, ["execute", "--list", "0", "--from", B, "--cursor", String(index), "--count", "1"]);
    model.send(one.transaction);
    assert.deepEqual(model.subs[0].txs.map((tx) => tx.executed), [index === 0, index === 1]);
    model.now += 604_801n;
    await blocked(model, ["execute", "--list", "0", "--from", B], /could be executed until .*need a new list in a new session/);
  });

  it("keeps a transaction within 16,777,216 gas and within a block", async () => {
    const heavy = { needs: () => ({ ok: true, uses: 9_000_000n }) };
    const two = [minStake(22, 1n), minStake(5, 1n)];
    const big = await approvedModel(two, heavy);
    const r = await ok(big, ["execute", "--list", "0", "--from", B]);
    assert.ok(r.transaction.gas <= 16_777_216n, "never above the EIP-7825 cap, even in a 60M block");
    assert.deepEqual(r.outcome.map((one) => one.ok), [true, false]);
    assert.match(r.warnings.join(), /1 \(too little gas is left when its turn comes: execute in parts with --cursor and --count\) would be SKIPPED/);
    big.send(r.transaction);
    const rest = await ok(big, ["execute", "--list", "0", "--cursor", "1", "--count", "1", "--from", B]);
    big.send(rest.transaction);
    assert.deepEqual(big.subs[0].txs.map((tx) => tx.executed), [true, true]);
    await blocked(live({ estimate: 18_000_000n }), ["submit", "--empty", "--from", A], /needs 18000000 gas, more than the 16777216 a transaction may use \(EIP-7825\)\. Use a shorter list/);
    // In a Gnosis-sized block, a limit above half the block still fits under the cap.
    const mid = await approvedModel(two, { needs: () => ({ ok: true, uses: 5_000_000n }), blockGasLimit: 17_000_000n });
    const both = await ok(mid, ["execute", "--list", "0", "--from", B]);
    assert.deepEqual(both.outcome.map((one) => one.ok), [true, true]);
    assert.ok(BigInt(both.transaction.gas) > 8_500_000n && BigInt(both.transaction.gas) <= 12_750_000n, `gas ${both.transaction.gas}`);
    const small = await approvedModel(two, { needs: () => ({ ok: true, uses: 8_000_000n }), blockGasLimit: 17_000_000n });
    const part = await ok(small, ["execute", "--list", "0", "--from", B]);
    assert.deepEqual(part.outcome.map((one) => one.ok), [true, false]);
    assert.match(part.warnings.join(), /1 \(too little gas is left when its turn comes: execute in parts with --cursor and --count\) would be SKIPPED/);
    const long = live({ estimate: 18_000_000n, blockGasLimit: 17_000_000n });
    await blocked(long, ["submit", "--empty", "--from", A], /more than fits in one Ethereum block \(17000000\)\. Use a shorter list/);
  });

  it("a call that hits an invalid opcode is reported as failing, wherever it stands", async () => {
    const stake = [5, 22, 7, 9, 11].map((court) => minStake(court, 1n));
    const burnt = (...courts) => ({ needs: (call) => { const burns = courts.some((court) => call.data.slice(10, 74) === court.toString(16).padStart(64, "0")); return { ok: !burns, burns }; } });
    for (const courts of [[5], [22, 7], [5, 22, 7, 9], [5, 22, 7, 9, 11]]) {
      for (const blockGasLimit of [60_000_000n, 17_000_000n]) {
        const model = live({ ...burnt(...courts), blockGasLimit });
        const r = await blocked(model, ["submit", "--list-file", listFile(stake), "--from", A], /would fail when the governor runs the list.*|invalid opcode/);
        assert.deepEqual(r.simulation.filter((one) => !one.ok).map((one) => Number(r.calls[one.index].decoded.args[0].value)).sort((a, b) => a - b), [...courts].sort((a, b) => a - b));
        assert.match(r.blocking.join(), /invalid opcode: INVALID"\); it uses up all the gas it is given/);
      }
    }
    // Good calls that together use most of a block are not mistaken for failing ones.
    const busy = live({ needs: () => ({ ok: true, uses: 3_000_000n }), blockGasLimit: 17_000_000n });
    assert.ok((await ok(busy, ["submit", "--list-file", listFile(stake), "--from", A])).simulation.every((one) => one.ok));
    // Too little gas left after it for the rest: the review names it and the way out.
    const many = await approvedModel([22, ...Array.from({ length: 12 }, (_, i) => 100 + i)].map((court) => minStake(court, 1n)), { needs: (call) => { const burns = call.data.slice(10, 74) === "16".padStart(64, "0"); return { ok: !burns, burns }; }, tight: true });
    assert.match((await blocked(many, ["execute", "--list", "0", "--from", B], /The execution would fail/)).blocking.join(), /Call \d+ uses up nearly all the gas: leave it out, running the calls before and after it with --cursor and --count/);
    await blocked(many, ["execute", "--list", "0", "--from", B, "--cursor", "13"], /List 0 has calls 0 to 12: there is none in that range/);
    // Once approved, the calls around it still run, and the review says what it costs.
    const model = await approvedModel(stake, burnt(22));
    const r = await ok(model, ["execute", "--list", "0", "--from", B]);
    const bad = r.calls.find((call) => call.title === "Court 22").index;
    assert.deepEqual(r.outcome.filter((one) => !one.ok).map((one) => one.index), [bad]);
    assert.match(r.warnings.join(), new RegExp(`Call ${bad} wastes nearly all the gas paid for: leave it out with --cursor and --count`));
    model.send(r.transaction);
    assert.deepEqual(model.subs[0].txs.map((tx) => tx.executed), stake.map((_one, i) => i !== bad));
  });

  it("a list too long to compare call by call can still be read, opposed and executed", async () => {
    const model = live();
    const long = Array.from({ length: 201 }, (_, i) => ({ to: KL, value: 0n, data: encodeFunctionData({ abi: klAbi, functionName: "changeSubcourtMinStake", args: [22n, BigInt(i)] }) })).sort((a, b) => (BigInt(callHashOf(a)) < BigInt(callHashOf(b)) ? -1 : 1));
    model.send({ from: C, to: GOV, value: 423n * E18 / 100n, data: encodeFunctionData({ abi, functionName: "submitList", args: [long.map((one) => one.to), long.map((one) => one.value), concatHex(long.map((one) => one.data)), long.map(() => 68n), "long"] }) });
    assert.equal((await ok(model, ["list", "--list", "0"])).calls.length, 201);
    const r = await ok(model, ["submit", "--empty", "--from", A]);
    assert.deepEqual([r.comparedWith[0].identical, r.comparedWith[0].calls, r.comparedWith[0].onlyInTheirs], [false, "201", null]);
    model.now = START + 626_401n + cur(model).offset;
    model.send((await ok(model, ["close", "--from", B])).transaction);
    const st = await ok(model, ["status"]);
    assert.match(st.possibleNow.join(), /execute --list 0: some of its 201 approved calls may not be executed/);
    await ok(model, ["votes"]);
    const part = await ok(model, ["execute", "--list", "0", "--from", B, "--cursor", "200"]);
    assert.deepEqual(part.calls.map((call) => call.index), [200]);
    const done = await ok(model, ["receipt", "--tx", model.send(part.transaction)]);
    assert.equal(model.subs[0].txs[200].executed, true);
    assert.deepEqual(done.effect.executed, [200], "a receipt names calls by their place in the whole list");
  });

  // ---- receipts and errors -------------------------------------------------
  it("receipt never reports success without proof", async () => {
    const model = live();
    const good = model.send((await ok(model, ["submit", "--empty", "--from", A])).transaction);
    assert.deepEqual((await ok(model, ["receipt", "--tx", good])).effect.submittedList, "0");
    await blocked(model, ["receipt", "--tx", model.send({ from: A, to: GOV, value: 0n, data: "0x" }, { status: "0x0" })], /REVERTED: it changed nothing/);
    const evidence = model.send({ from: A, to: GOV, value: 0n, data: encodeFunctionData({ abi, functionName: "submitEvidence", args: ["/ipfs/x"] }) });
    await blocked(model, ["receipt", "--tx", evidence], /not a direct call to one of the Kleros DAO governor's functions/);
    await fails(model, ["receipt", "--tx", `0x${"f".repeat(64)}`], "input", /is not known to this Ethereum RPC/);
  });

  it("an RPC failure is a network error, not an answer, and never prints the RPC's key", async () => {
    const KEY = "sk-secret-1234567890";
    const model = live({ fail: (method) => { if (method === "eth_estimateGas") throw new HttpStatus(401, `bad key ${KEY}`); } });
    const r = await cli(["submit", "--empty", "--from", A, "--governor", "kleros", "--rpc-url", `${rpcFor(model)}?key=${KEY}`]);
    assert.equal(r.code, 1, r.out);
    assert.equal(r.json.kind, "network", r.out);
    assert.ok(!r.out.includes(KEY), r.out);
    const limited = live({ noSimulation: true });
    await fails(limited, ["submit", "--list-file", listFile([minStake(22, 1n)]), "--from", A], "network", /could not be simulated .*Retry with an RPC that serves eth_simulateV1/);
  });

  it("never asks the RPC to sign or send, and sends the services no wallet address", async () => {
    const model = live();
    const web = defaultWeb();
    await ok(model, ["submit", "--list-file", listFile([minStake(22, 1900n * E18)]), "--from", A], web);
    assert.deepEqual(model.requests.filter((r) => /send(Raw)?Transaction|eth_sign|personal_|wallet_/.test(r.method)), []);
    assert.ok(web.seen.length >= 2);
    for (const { url, body } of web.seen) assert.ok(!`${url}${body ?? ""}`.toLowerCase().includes(A.slice(2).toLowerCase()), url);
  });

  it("works as a separate process, with exit codes 0 and 2", async () => {
    const model = live();
    const spawnCli = (args) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", pathToFileURL(tsxLoader).href, script, ...args], { env: { ...process.env, DEBUG: "", TSX_TSCONFIG_PATH: path.join(scriptsDir, "tsconfig.json") }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (code) => resolve(finish(code, stdout, stderr)));
    });
    const common = ["--governor", "kleros", "--rpc-url", rpcFor(model), "--from", A];
    const ready = await spawnCli(["submit", "--empty", "--human", ...common]);
    assert.equal(ready.code, 0, ready.out);
    assert.match(ready.stdout, /PREPARED TRANSACTION/);
    const closed = await spawnCli(["close", "--human", ...common]);
    assert.equal(closed.code, 2, closed.out);
    assert.match(closed.stdout, /BLOCKED — DO NOT SIGN/);
    assert.doesNotMatch(closed.stdout, /Calldata:/);
  });
});
const cur = (model) => model.sessions.at(-1);
