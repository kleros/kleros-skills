// kleros-v1-create-dispute: prose ↔ helper drift checks, plus the helper's offline
// behaviour (validation, extra-data encoding, argument parsing, exit codes). No RPC,
// no IPFS: the on-chain commands are covered by v1-create-dispute-rpc.test.js.
// The behaviour suite needs the helper's own dependencies: run
// `npm ci --ignore-scripts --prefix kleros-v1-create-dispute/scripts` first.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const skillDir = path.join(__dirname, "..", "kleros-v1-create-dispute");
const skill = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
const caseFormat = fs.readFileSync(path.join(skillDir, "references", "case-format.md"), "utf8");
const afterCreation = fs.readFileSync(path.join(skillDir, "references", "after-creation.md"), "utf8");
const helper = fs.readFileSync(path.join(skillDir, "scripts", "prepare-v1-dispute.ts"), "utf8");

// Independent copy of the enabled deployments and the Gnosis implementation pin (on chain 2026-11-26).
const ENABLED = [
  { key: "gnosis", chainId: "100", kl: "0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002", proxy: "0xC7aDD3C961f7935CB4914E37DA991D2f1Cd7986c" },
  { key: "sepolia", chainId: "11155111", kl: "0x90992fb4E15ce0C59aEFfb376460Fda4Ee19C879", proxy: "0x009cA5A0B816156F91B29A93d7688c52480BaB24" },
];
const GNOSIS_PIN = "0x87E1bfEB31Ac4FA857a08471847122ec338F3cF2";
const ETHEREUM = { kl: "0x988b3A538b618C7A603e1c11Ab82Cd16dbE28069", proxy: "0x99489D7bb33539F3D1A401741E56e8f02B9AE0Cf" };
const ETHEREUM_REFUSAL = "Ethereum mainnet (chain 1) is not enabled in this skill. Use gnosis (chain 100, production) or sepolia (chain 11155111, test).";
// Launch hardening (see helper-launch.test.js): the lockfile's tsx loaded straight into
// node with the skill's own tsconfig; no npm exec / npx. Shown once in full, commands as `… <cmd>`.
const INVOKE = 'NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${CLAUDE_SKILL_DIR}/scripts/tsconfig.json" node --import "${CLAUDE_SKILL_DIR}/scripts/node_modules/tsx/dist/loader.mjs" "${CLAUDE_SKILL_DIR}/scripts/prepare-v1-dispute.ts"';
const CMD = "…";
const COMMANDS = ["validate", "quote", "preflight", "prepare", "simulate", "evidence", "receipt"];
const frontmatter = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";

describe("kleros-v1-create-dispute", () => {
  it("has house-style frontmatter: name and a double-quoted description with positive and negative triggers", () => {
    assert.match(frontmatter, /^name: kleros-v1-create-dispute$/m);
    const description = frontmatter.match(/^description: "(.*)"$/m)?.[1];
    assert.ok(description, "description must be one double-quoted line");
    assert.ok(!description.includes('"'), "no inner double quotes");
    // Agent Skills caps descriptions at 1024; stay well under, in the siblings' range.
    assert.ok(description.length >= 800 && description.length <= 920, `description is ${description.length} characters; keep it within 800-920`);
    assert.match(description, /Gnosis/);
    assert.match(description, /Agentic Court/);
    assert.match(description, /Do NOT use for Kleros V2 disputes on Arbitrum \(use kleros-create-dispute\)/);
    assert.match(description, /kleros-v1-juror/);
    assert.match(description, /never signs/);
  });

  it("has every house-style section and no draft banner", () => {
    for (const heading of ["## When NOT to use", "## Networks", "## Flow", "## Helper", "## Evidence after dispute creation", "## Non-negotiable invariants", "## Example — Sepolia rehearsal", "## Sources", "## Feedback"]) {
      assert.ok(skill.includes(`\n${heading}\n`), `missing ${heading}`);
    }
    assert.doesNotMatch(skill, /\bdraft,? 20\d\d|> \*\*Draft/i, "has no draft marker");
    assert.match(skill, /\[\.\.\/feedback\/SKILL\.md\]\(\.\.\/feedback\/SKILL\.md\)/);
    assert.match(skill, /\.\.\/kleros-ipfs-upload\/SKILL\.md/);
  });

  it("pins both enabled deployments and the Gnosis implementation in the helper and the skill", () => {
    for (const network of ENABLED) {
      for (const value of [network.chainId, network.kl, network.proxy]) {
        assert.ok(helper.includes(value), `helper is missing ${value}`);
        assert.ok(skill.includes(value), `SKILL.md is missing ${value}`);
      }
    }
    assert.ok(helper.includes(GNOSIS_PIN) && skill.includes(GNOSIS_PIN));
  });

  it("lists Ethereum mainnet as not enabled in SKILL.md but never puts its addresses in the helper", () => {
    assert.match(skill, /Ethereum mainnet \(\*\*not enabled\*\*\)/);
    assert.match(skill, /refuses Ethereum mainnet by chain ID and by\s+name/);
    assert.doesNotMatch(skill, /planned/i);
    for (const address of Object.values(ETHEREUM)) {
      assert.ok(skill.includes(address), `SKILL.md lists ${address}`);
      assert.ok(!helper.toLowerCase().includes(address.toLowerCase()), `${address} must not be usable by the helper`);
    }
  });

  it("never hardcodes a deployment address outside the NETWORKS table", () => {
    const table = helper.slice(helper.indexOf("export const NETWORKS = {"), helper.indexOf("} as const;"));
    const outside = helper.replace(table, "");
    for (const network of ENABLED) {
      for (const address of [network.kl, network.proxy]) assert.ok(!outside.includes(address), `${address} leaked outside the NETWORKS table`);
    }
    assert.ok(!outside.includes(GNOSIS_PIN), "the pin lives in the table");
  });

  it("documents every command with the path-independent, lockfile-pinned invocation", () => {
    assert.ok(skill.includes(`${INVOKE} COMMAND …`), "the full hardened invocation is shown");
    for (const command of COMMANDS) assert.match(skill, new RegExp(`^${CMD} ${command}\\s`, "m"), `SKILL.md does not document ${command}`);
    assert.ok(skill.includes('npm ci --ignore-scripts --prefix "${CLAUDE_SKILL_DIR}/scripts"'));
    assert.doesNotMatch(skill, /npm\s+(?:--prefix\s+\S+\s+)?exec\s+--|exec -- tsx/, "npm exec puts the working folder's node_modules/.bin on PATH");
    assert.match(skill, /`\$\{CLAUDE_SKILL_DIR\}` is the directory containing this SKILL\.md/);
    assert.doesNotMatch(skill, /npx tsx\s+["$\w]/, "a bare npx tsx installs an unpinned tsx");
    assert.ok(skill.includes(`${CMD} validate  --network NET [--case CASE] [--metaevidence FILE] [--evidence FILE]`));
    assert.ok(skill.includes(`${CMD} evidence  --evidence-uri /ipfs/CID --rpc-url RPC (--dispute ID | --creation-tx 0x...)`));
    assert.ok(skill.includes(`${CMD} receipt   --tx 0x... --rpc-url RPC [--dispute ID]`));
    assert.ok(skill.includes('`(cd "${CLAUDE_SKILL_DIR}/scripts" && npx -y @kleros/agentkit@0.3.0 dispute brief <id> --chain gnosis)`'), "pinned read-back command, run from the skill's scripts/ folder");
    for (const line of skill.split("\n").filter((l) => l.includes("@kleros/agentkit@"))) assert.match(line, /\(cd "\$\{CLAUDE_SKILL_DIR\}\/scripts" && npx -y @kleros\/agentkit@|`@kleros\/agentkit`/, `agentkit not run from the skill's scripts/ folder: ${line}`);
    assert.doesNotMatch(`${skill}\n${helper}`, /`kleros dispute brief/, "the read-back is always the pinned npx form");
  });

  it("states the exit codes, the stop rule and the silent fallbacks the helper guards", () => {
    for (const code of ["`0`", "`2`", "`1`", "`64`"]) assert.ok(skill.includes(`- ${code} —`), `exit code ${code}`);
    assert.match(skill, /On `ok:false` or any non-zero exit, stop/);
    assert.match(skill, /unknown court\s+becomes \*\*court 0\*\*/);
    assert.match(skill, /exactly 64 bytes/);
    assert.match(skill, /buys extra jurors and is\s+never refunded/);
    assert.match(skill, /2²⁵⁶−2/);
  });

  it("keeps the evidence key, the URI form and the three outcomes explicit", () => {
    assert.match(skill, /The evidence group is not the dispute ID/);
    assert.match(skill, /takes a\s+\*\*URI\*\*, not inline JSON/);
    assert.match(skill, /indexed and visible/);
    assert.match(skill, /Never write a CID you did not receive from an actual upload/);
    assert.doesNotMatch(skill, /--evidence-group/, "V1 has no group flag: the group is always derived");
  });

  it("keeps the fact-checked appeal, ruling and timing facts (appeals and the keeper as reference only)", () => {
    assert.match(skill, /proxy stores \*\*that\*\* ruling/);
    assert.match(skill, /\*\*last phase\s+change\*\*/);
    assert.match(skill, /\[references\/after-creation\.md\]\(references\/after-creation\.md\)/);
    assert.match(afterCreation, /^Reference only: this skill and its helper do not prepare these calls\.$/m);
    assert.match(afterCreation, /\*\*2×\*\* the cost for the current\s+winner and \*\*3×\*\* for the loser/);
    assert.match(afterCreation, /\*\*last phase\s+change\*\*/);
  });

  it("binds the approval to the exact transaction and network", () => {
    assert.match(skill, /`prepare --network <approved> --max-fee <approved fee> --expect-calldata <approved\s+Calldata> --from <wallet>`/);
    assert.match(skill, /only if\s+the user explicitly approves that retry: never automatically, and never to get past a\s+check that blocked/);
  });

  it("describes on-chain interaction only, never how to decide or vote", () => {
    for (const text of [skill, caseFormat, afterCreation]) {
      assert.doesNotMatch(text, /\b(you should vote|how to vote|which option is (right|correct)|weigh the evidence|judge the evidence|coheren)/i);
    }
  });

  // Also checked by test/evals/check-graders.mjs (which needs its own `npm ci`); this copy
  // runs in `npm test` with a plain-text parse, so it needs no yaml dependency.
  it("eval graders: the V1 and V2 Skill patterns tell the two skills apart", () => {
    const evalDir = path.join(__dirname, "evals", "kleros-v1-create-dispute");
    const samples = {
      v1: JSON.stringify({ skill: "kleros-skills:kleros-v1-create-dispute" }),
      v1Bare: JSON.stringify({ skill: "kleros-v1-create-dispute" }),
      v2: JSON.stringify({ skill: "kleros-skills:kleros-create-dispute" }),
      juror: JSON.stringify({ skill: "kleros-skills:kleros-v1-juror" }),
    };
    const expected = {
      "v1-create-dispute-fired": { v1: true, v1Bare: true, v2: false, juror: false },
      "v1-create-dispute-not-fired": { v1: true, v2: false },
      "create-dispute-not-fired": { v2: true, v1: false },
      "skill-fired": { v2: true, v1: false },
    };
    const cases = fs.readdirSync(evalDir).filter((name) => fs.existsSync(path.join(evalDir, name, "case.yaml")));
    assert.ok(cases.length >= 4, `at least 4 cases, got ${cases.length}`);
    let positives = 0;
    for (const name of cases) {
      const text = fs.readFileSync(path.join(evalDir, name, "case.yaml"), "utf8");
      assert.match(text, new RegExp(`^name: kleros-v1-create-dispute/${name}$`, "m"));
      assert.match(text, /^schema_version: "1\.1"$/m);
      assert.match(text, /allowed_tools: \[Skill, Read, Glob, Grep\]/, `${name} stays read-only`);
      const graders = text.split(/\n  - name: /).slice(1).map((block) => ({
        name: block.split("\n")[0].trim(),
        inputMatch: block.match(/input_match: '([^']+)'/)?.[1],
        never: /\n    max: 0/.test(block),
      }));
      const v2 = graders.filter((g) => g.inputMatch && new RegExp(g.inputMatch).test(samples.v2));
      assert.equal(v2.length, 1, `${name}: exactly one kleros-create-dispute Skill grader`);
      for (const grader of graders.filter((g) => expected[g.name])) {
        for (const [sample, want] of Object.entries(expected[grader.name])) {
          assert.equal(new RegExp(grader.inputMatch).test(samples[sample]), want, `${name} ${grader.name} on ${sample}`);
        }
      }
      if (graders.some((g) => g.name === "v1-create-dispute-fired" && !g.never)) positives += 1;
    }
    assert.ok(positives >= 2 && cases.length - positives >= 2, "at least two should-fire and two should-not-fire cases");
  });

  it("documents the MetaEvidence and evidence formats the helper enforces", () => {
    assert.match(caseFormat, /"type": "single-select"/);
    assert.match(caseFormat, /dynamicScriptURI` and `evidenceDisplayInterfaceURI` are refused/);
    assert.match(caseFormat, /Ruling `0` is not in `titles`/);
    assert.match(caseFormat, /an empty string is refused/);
  });
});

// ---------------------------------------------------------------------------
// Helper behaviour (offline). Spawns the real CLI the way SKILL.md launches it.
// ---------------------------------------------------------------------------
const scriptsDir = path.join(skillDir, "scripts");
const script = path.join(scriptsDir, "prepare-v1-dispute.ts");
// Launched like production (SKILL.md): node + the scripts' tsx loader + the skill-owned tsconfig.
const tsxLoader = path.join(scriptsDir, "node_modules", "tsx", "dist", "loader.mjs");
const tsxApi = path.join(scriptsDir, "node_modules", "tsx", "dist", "esm", "api", "index.cjs");
const fixtures = path.join(__dirname, "fixtures", "kleros-v1-create-dispute");
const haveDeps = fs.existsSync(tsxLoader) && fs.existsSync(tsxApi);
const skipReason = haveDeps ? false : "helper deps missing: run `npm ci --ignore-scripts` in kleros-v1-create-dispute/scripts";
if (!haveDeps && process.env.CI) {
  throw new Error("CI is set but kleros-v1-create-dispute/scripts deps are missing: run `npm ci --ignore-scripts --prefix kleros-v1-create-dispute/scripts` before `npm test`");
}

function run(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(tsxLoader).href, script, ...args], { env: { ...process.env, DEBUG: "", TSX_TSCONFIG_PATH: path.join(scriptsDir, "tsconfig.json") }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, out: `${stdout}\n${stderr}` }); });
  });
}
const fixture = (name) => path.join(fixtures, `${name}.json`);
// Syntactically valid but unreachable: argument errors must fire before any network call.
const DEAD_RPC = "http://127.0.0.1:9";
const word = (n) => BigInt(n).toString(16).padStart(64, "0");

describe("kleros-v1-create-dispute helper behaviour (offline)", { skip: skipReason, concurrency: Math.max(2, os.availableParallelism?.() ?? 4) }, () => {
  let h;
  before(async () => {
    const { tsImport } = require(tsxApi);
    h = await tsImport(script, __filename);
  });
  const parseJson = (result) => {
    try { return JSON.parse(result.stdout); } catch { return assert.fail(`stdout is not one JSON object:\n${result.out}`); }
  };
  const assertCleanError = (result, code, kind) => {
    assert.equal(result.code, code, result.out);
    const output = parseJson(result);
    assert.equal(output.ok, false);
    assert.equal(output.kind, kind, result.out);
    assert.doesNotMatch(result.out, /\n\s+at .+:\d+:\d+/, "no stack trace without DEBUG");
    assert.equal(result.stderr.split("\n").filter(Boolean).length, 1, "stderr is one line");
    return output;
  };
  const meBase = () => JSON.parse(fs.readFileSync(fixture("metaevidence-valid"), "utf8"));
  const authorError = (patch, ro) => {
    const value = { ...meBase(), ...patch };
    if (ro) value.rulingOptions = { ...value.rulingOptions, ...ro };
    try { h.checkMetaEvidence(value, "author", 500, "MetaEvidence file"); } catch (error) { return error.message; }
    return assert.fail(`expected a refusal for ${JSON.stringify({ patch, ro })}`);
  };

  // ---- extra data ------------------------------------------------------------
  it("extra data golden vectors: abi.encode(uint256 court, uint256 jurors), exactly 64 bytes", () => {
    assert.equal(h.encodeExtraData(21n, 3n), `0x${word(21)}${word(3)}`);
    assert.equal(h.encodeExtraData(21n, 3n), "0x00000000000000000000000000000000000000000000000000000000000000150000000000000000000000000000000000000000000000000000000000000003");
    assert.equal(h.encodeExtraData(4n, 3n), `0x${word(4)}${word(3)}`);
    const uint96Max = (1n << 96n) - 1n;
    assert.equal((h.encodeExtraData(uint96Max, 10_001n).length - 2) / 2, 64);
    assert.equal(h.validateCase({ court: "021" }).extraData, `0x${word(21)}${word(3)}`, "decimal normalised, 3 jurors by default");
  });

  it("validateCase: decimal court in uint96, odd positive jurors, strict keys, /ipfs/ URI", () => {
    const uint96Max = (1n << 96n) - 1n;
    assert.equal(h.validateCase({ court: uint96Max.toString(), jurors: 1 }).court, uint96Max);
    assert.throws(() => h.validateCase({ court: (uint96Max + 1n).toString() }), /court .* is out of range/);
    for (const court of ["0x15", " 21", "-1", "21.0", "abc", ""]) assert.throws(() => h.validateCase({ court }), /court must be a decimal integer/, court);
    assert.throws(() => h.validateCase({ court: 21 }), (error) => error.name === "ZodError");
    for (const jurors of [2, 4, 10_000]) assert.throws(() => h.validateCase({ court: "21", jurors }), /jurors must be odd/, String(jurors));
    for (const jurors of [0, -3, 3.5, 10_003]) assert.throws(() => h.validateCase({ court: "21", jurors }), (error) => error.name === "ZodError", String(jurors));
    assert.throws(() => h.validateCase({ court: "21", numberOfRulingOptions: 2 }), /Unrecognized key/);
    assert.throws(() => h.validateCase({ court: "21", metaEvidenceURI: "ipfs://QmX1111111111111111111111111111111111111111111" }), /ipfs:\/\/ scheme, which Kleros V1 interfaces do not read; write it as \/ipfs\/QmX1111111111111111111111111111111111111111111/);
    for (const uri of ["/ipfs/Qm/../x", "/ipfs/Qm x", "/ipfs/", "/ipfs/QmA/%2e%2e/QmB", "/ipfs/Qm/x?y", "https://cdn.kleros.link/ipfs/Qm", "/ipfs/Qm\u200bX"]) {
      assert.throws(() => h.validateCase({ court: "21", metaEvidenceURI: uri }), /metaEvidenceURI must be a content-addressed IPFS reference/, uri);
    }
    // F4: only CIDv0 (Qm + 44 base58btc) and lowercase base32 CIDv1 (b…), the forms the V1 Court reads;
    // and no control or line-separator characters anywhere in the path.
    const v0 = "QmWqmoEXcmKHgeKX3NUk9mMRssZymUj9sYQSQ3vvxTiyDA";
    const v1 = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";
    for (const ok of [`/ipfs/${v0}`, `/ipfs/${v1}`, `/ipfs/${v0}/policy.pdf`]) assert.equal(h.normalizeIpfsUri(ok, "u"), ok);
    for (const bad of ["/ipfs/QmX", `/ipfs/${v0}0`, `/ipfs/${v0.replace("W", "0")}`, `/ipfs/${v1.toUpperCase()}`, "/ipfs/zdj7Wabc", `/ipfs/${v0}/a\u001b[2Kb`, `/ipfs/${v0}/a\u0085b`, `/ipfs/${v0}/a\u2028b`]) {
      assert.throws(() => h.normalizeIpfsUri(bad, "u"), /content-addressed IPFS reference/, JSON.stringify(bad));
    }
    // A reused on-chain fileURI keeps tolerating C1 (mis-encoded names) but not line separators or bidi.
    for (const bad of [`/ipfs/${v0}/a\u2028b.pdf`, `/ipfs/${v0}/a\u2029b.pdf`, `/ipfs/${v0}/a\u202Eb.pdf`, `/ipfs/${v0}/a\u2066b.pdf`]) {
      assert.throws(() => h.checkOnchainFileUri(bad, "fileURI"), /content-addressed IPFS reference/, JSON.stringify(bad));
    }
    assert.equal(h.checkOnchainFileUri(`/ipfs/${v0}/Poli\u00cc\u0081tica.pdf`, "fileURI"), `/ipfs/${v0}/Poli\u00cc\u0081tica.pdf`);
    const draft = h.validateCase({ court: "0" });
    assert.ok(draft.warnings.some((warning) => /Court 0 is the General Court/.test(warning)));
    assert.ok(draft.warnings.some((warning) => /metaEvidenceURI is not set yet/.test(warning)));
  });

  // ---- MetaEvidence ------------------------------------------------------------
  it("MetaEvidence (author mode): a valid file yields the full ballot with ruling 0 first", () => {
    const result = h.checkMetaEvidence(meBase(), "author", 700, "MetaEvidence file");
    assert.equal(result.numberOfRulingOptions, 2n);
    assert.deepEqual(result.ballot.map((option) => [option.ruling, option.title, option.reserved]), [["0", "Refuse to Arbitrate", true], ["1", "Yes, delivered", false], ["2", "No, not delivered", false]]);
    assert.deepEqual(result.warnings, []);
  });

  it("MetaEvidence (author mode): refuses everything the V1 Court cannot show or this skill does not create", () => {
    const cases = [
      [{ dynamicScriptURI: "/ipfs/QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj" }, undefined, /dynamicScriptURI is not allowed/],
      [{ evidenceDisplayInterfaceURI: "/ipfs/QmX1111111111111111111111111111111111111111111/index.html" }, undefined, /evidenceDisplayInterfaceURI is not allowed/],
      [{}, { type: "multiple-select" }, /rulingOptions\.type must be "single-select"/],
      [{}, { type: undefined }, /rulingOptions\.type must be "single-select" \(got undefined\)/],
      [{}, { titles: ["Only"], descriptions: ["x"] }, /titles has 1 entries/],
      [{}, { titles: Array.from({ length: 33 }, (_, i) => `Option ${i}`), descriptions: Array.from({ length: 33 }, () => "d") }, /titles has 33 entries/],
      [{}, { titles: ["Pay", "pay\u200b"] }, /duplicates another title/],
      [{}, { titles: ["Pay", "Ｉｎｖａｌｉｄ"] }, /repeats ruling 0/],
      [{}, { titles: ["Pay", ""] }, /titles\[1\] must be a non-empty string/],
      [{}, { descriptions: ["only one"] }, /descriptions has 1 entries for 2 titles/],
      [{}, { descriptions: ["a", ""] }, /descriptions\[1\] is empty/],
      [{ description: "" }, undefined, /description is missing or empty/],
      [{ question: " " }, undefined, /question must be a non-empty string/],
      [{ title: undefined }, undefined, /title must be a non-empty string/],
      [{ category: "" }, undefined, /category is empty/],
      [{ fileTypeExtension: "" }, undefined, /fileTypeExtension is empty/],
      [{ fileTypeExtension: "  " }, undefined, /fileTypeExtension is empty/],
      [{ fileTypeExtension: 1 }, undefined, /fileTypeExtension must be a string/],
      [{ fileURI: "" }, undefined, /fileURI is empty: omit it/],
      [{ fileURI: "ipfs://QmPoLicy11111111111111111111111111111111111111" }, undefined, /ipfs:\/\/ scheme/],
      [{ fileURI: "/ipfs/QmPoLicy11111111111111111111111111111111111111/My Policy.pdf" }, undefined, /fileURI must be a content-addressed IPFS reference/],
      [{ aliases: { "0x00000000000000000000000000000000000000AA": "Client" } }, undefined, /must be a lowercase 0x address/],
      [{ rulingOption: {} }, undefined, /unknown field "rulingOption"/],
    ];
    for (const [patch, ro, error] of cases) assert.match(authorError(patch, ro), error, JSON.stringify({ patch, ro }));
    // Every problem is reported at once, not one per run.
    const all = authorError({ description: "", category: "" }, { descriptions: [] });
    for (const piece of [/description is missing/, /category is empty/, /descriptions has 0 entries/]) assert.match(all, piece);
    assert.throws(() => h.checkMetaEvidence(meBase(), "author", 70_000, "MetaEvidence file"), /over the 65536-byte cap/);
    assert.throws(() => h.checkMetaEvidence(["x"], "author", 10, "MetaEvidence file"), /must be a JSON object/);
  });

  it("MetaEvidence (on-chain mode): tolerates what the Dispute Resolver writes, refuses what breaks the ballot", () => {
    const real = JSON.parse(fs.readFileSync(fixture("metaevidence-onchain-QmNM6fv63"), "utf8"));
    const result = h.checkMetaEvidence(real, "onchain", 434, "MetaEvidence");
    assert.equal(result.dynamicScript, "dispute-resolver");
    assert.equal(result.numberOfRulingOptions, 2n);
    assert.ok(result.warnings.some((warning) => warning.includes(h.DISPUTE_RESOLVER_SCRIPT)));
    const soft = h.checkMetaEvidence({ ...real, description: "", category: "", fileURI: "", rulingOptions: { ...real.rulingOptions, descriptions: [] } }, "onchain", 400, "MetaEvidence");
    assert.equal(soft.fileURI, null);
    assert.equal(soft.warnings.length, 5, soft.warnings.join(" | "));
    assert.equal(h.checkMetaEvidence({ ...real, fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/DOGE case references.pdf" }, "onchain", 400, "MetaEvidence").fileURI, "/ipfs/QmX1111111111111111111111111111111111111111111/DOGE case references.pdf");
    const emptyExtension = h.checkMetaEvidence({ ...real, fileTypeExtension: "" }, "onchain", 400, "MetaEvidence");
    assert.ok(emptyExtension.warnings.some((warning) => /fileTypeExtension is empty/.test(warning)), "a quality issue, so a warning on chain");
    // 37 of the 85 Gnosis Dispute Resolver files (e.g. local ID 79) name their policy with
    // mis-encoded accents: C1 controls U+00CC U+0081. Accepted with a warning; C0 and DEL are not.
    const misEncoded = "/ipfs/QmWuXCDoL6Vks4WtPu9y18wqmrq2JMNmL6JZUStunQjQmc/Poli\u00cc\u0081tica de Interpretacio\u00cc\u0081n de Disputas Lemon.pdf";
    const accepted = h.checkMetaEvidence({ ...real, fileURI: misEncoded }, "onchain", 400, "MetaEvidence");
    assert.equal(accepted.fileURI, misEncoded);
    assert.ok(accepted.warnings.some((warning) => /mis-encoded file name \(C1 control characters\)/.test(warning)), accepted.warnings.join(" | "));
    assert.match(authorError({ fileURI: misEncoded }), /fileURI must be a content-addressed IPFS reference/, "never in a file authored for a new case");
    for (const [patch, error] of [
      [{ dynamicScriptURI: "/ipfs/Qmother111111111111111111111111111111111111111" }, /dynamicScriptURI is not allowed/],
      [{ evidenceDisplayInterfaceURI: "/ipfs/QmX1111111111111111111111111111111111111111111" }, /evidenceDisplayInterfaceURI is not allowed/],
      [{ rulingOptions: { ...real.rulingOptions, type: "uint" } }, /single-select/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/../QmY" }, /fileURI must be a content-addressed IPFS reference/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a%20b" }, /fileURI must be a content-addressed IPFS reference/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a\u0001b.pdf" }, /fileURI must be a content-addressed IPFS reference/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a\tb.pdf" }, /fileURI must be a content-addressed IPFS reference/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a\nb.pdf" }, /fileURI must be a content-addressed IPFS reference/],
      [{ fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a\u007fb.pdf" }, /fileURI must be a content-addressed IPFS reference/],
    ]) {
      assert.throws(() => h.checkMetaEvidence({ ...real, ...patch }, "onchain", 400, "MetaEvidence"), error, JSON.stringify(patch));
    }
  });

  it("evidence JSON: name and description required, fileURI optional but never empty, strict keys, 64 KiB", () => {
    assert.deepEqual(h.checkEvidence({ name: " Note ", description: "x" }, 30, "evidence"), { name: "Note", description: "x" });
    assert.deepEqual(h.checkEvidence({ name: "Log", description: "y", fileURI: "/ipfs/QmX1111111111111111111111111111111111111111111/a.pdf", evidenceSide: 0 }, 60, "evidence").fileURI, "/ipfs/QmX1111111111111111111111111111111111111111111/a.pdf");
    assert.throws(() => h.checkEvidence({ name: "Log", description: "y", fileURI: "" }, 50, "evidence"), /fileURI is empty; omit it/);
    for (const padded of [" /ipfs/QmX1111111111111111111111111111111111111111111/a.pdf", "/ipfs/QmX1111111111111111111111111111111111111111111/a.pdf ", "\t/ipfs/QmX1111111111111111111111111111111111111111111/a.pdf\n"]) {
      assert.throws(() => h.checkEvidence({ name: "Log", description: "y", fileURI: padded }, 50, "evidence"), /fileURI has leading or trailing whitespace/, JSON.stringify(padded));
    }
    assert.throws(() => h.checkEvidence({ name: "Log", description: "" }, 50, "evidence"), (error) => error.name === "ZodError");
    assert.throws(() => h.checkEvidence({ name: "Log", description: "y", evidence: "/ipfs/Qm" }, 50, "evidence"), /Unrecognized key/);
    assert.throws(() => h.checkEvidence({ name: "Log", description: "y", evidenceSide: -1 }, 50, "evidence"), (error) => error.name === "ZodError");
    assert.throws(() => h.checkEvidence({ name: "Log", description: "y" }, 70_000, "evidence"), /over the 65536-byte cap/);
  });

  // ---- CLI: validate ------------------------------------------------------------
  it("validate: case + MetaEvidence + evidence offline, exit 0", async () => {
    const result = await run("validate", "--case", fixture("case-gnosis-21"), "--network", "gnosis", "--metaevidence", fixture("metaevidence-valid"), "--evidence", fixture("evidence-valid"));
    assert.equal(result.code, 0, result.out);
    const output = parseJson(result);
    assert.equal(output.ok, true);
    assert.deepEqual(output.blocking, []);
    assert.equal(output.case.extraData, `0x${word(21)}${word(3)}`);
    assert.equal(output.metaEvidence.numberOfRulingOptions, "2");
    assert.equal(output.evidence.name, "Delivery log");
    assert.equal(output.network.chainId, 100);
    const lint = await run("validate", "--metaevidence", fixture("metaevidence-valid"), "--network", "sepolia");
    assert.equal(lint.code, 0, lint.out);
    assert.ok(!("case" in parseJson(lint)), "--case may be left out to lint a file before upload");
    const draft = parseJson(await run("validate", "--case", fixture("case-draft"), "--network", "gnosis"));
    assert.equal(draft.case.metaEvidenceURI, null);
    assert.match(draft.nextStep, /then run preflight/);
    // Evidence alone: the next step is its upload and the evidence command, not a case preflight.
    const evidenceOnly = await run("validate", "--evidence", fixture("evidence-valid"), "--network", "gnosis");
    assert.equal(evidenceOnly.code, 0, evidenceOnly.out);
    const next = parseJson(evidenceOnly).nextStep;
    assert.match(next, /Upload this evidence JSON with kleros-ipfs-upload \(operation=evidence\), then run evidence --evidence-uri \/ipfs\/<CID>/);
    assert.doesNotMatch(next, /preflight/);
  });

  it("validate: refusals are exit 1 / input with one concise JSON error", async () => {
    let output = assertCleanError(await run("validate", "--case", fixture("case-even-jurors"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /jurors must be odd, got 4/);
    output = assertCleanError(await run("validate", "--case", fixture("case-court-hex"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /court must be a decimal integer/);
    output = assertCleanError(await run("validate", "--case", fixture("case-ipfs-scheme"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /ipfs:\/\/ scheme/);
    output = assertCleanError(await run("validate", "--case", fixture("malformed"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /case file ".*malformed\.json" is not valid JSON/);
    output = assertCleanError(await run("validate", "--case", fixture("does-not-exist"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /cannot read case file .*no such file/);
    output = assertCleanError(await run("validate", "--metaevidence", fixture("metaevidence-onchain-QmNM6fv63"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /dynamicScriptURI is not allowed/, "a Dispute Resolver file is not a template for a new case");
    output = assertCleanError(await run("validate", "--evidence", fixture("case-gnosis-21"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /^invalid input: /);
    output = assertCleanError(await run("validate", "--evidence", fixture("evidence-padded-fileuri"), "--network", "gnosis"), 1, "input");
    assert.match(output.error, /fileURI has leading or trailing whitespace/, "never trimmed into a URI the uploaded file does not hold");
  });

  it("validate refuses Ethereum mainnet with exit 1, and an unknown network with exit 64", async () => {
    for (const name of ["ethereum", "mainnet", "1"]) {
      const output = assertCleanError(await run("validate", "--case", fixture("case-gnosis-21"), "--network", name), 1, "input");
      assert.equal(output.error, ETHEREUM_REFUSAL);
    }
    const output = assertCleanError(await run("validate", "--case", fixture("case-gnosis-21"), "--network", "arbitrum"), 64, "usage");
    assert.match(output.error, /unknown --network "arbitrum"; use gnosis or sepolia/);
    assert.equal(h.networkByAlias("xdai").key, "gnosis");
    assert.equal(h.networkByAlias("11155111").key, "sepolia");
  });

  // ---- CLI: arguments and exit codes -------------------------------------------
  it("--help, -h and no arguments print usage and exit 0", async () => {
    for (const args of [["--help"], ["-h"], [], ["quote", "--help"]]) {
      const result = await run(...args);
      assert.equal(result.code, 0, result.out);
      assert.match(result.stdout, /^usage: prepare-v1-dispute\.ts <command>/);
    }
  });

  it("usage errors exit 64 before any network call", async () => {
    const cases = [
      [["frobnicate"], /unknown command: frobnicate/],
      [["quote", "--case", fixture("case-gnosis-21"), "--rpc-url", DEAD_RPC, "--maxfee", "1"], /unknown flag --maxfee for quote/],
      [["quote", "--case", fixture("case-gnosis-21"), "--rpc-url", DEAD_RPC, "--max-fee"], /--max-fee needs a value/],
      [["quote", "--case", fixture("case-gnosis-21"), "--max-fee", "--rpc-url", DEAD_RPC], /--max-fee needs a value/],
      [["quote", "--case", fixture("case-gnosis-21"), "--rpc-url", DEAD_RPC, "--max-fee", "2,25"], /--max-fee must be a decimal amount of the native coin/],
      [["simulate", "--case", fixture("case-gnosis-21"), "--rpc-url", DEAD_RPC], /--from is required for simulate/],
      [["simulate", "--case", fixture("case-gnosis-21"), "--rpc-url", DEAD_RPC, "--from", "0x1234"], /--from must be a 0x-prefixed 20-byte address/],
      [["quote", "--case", fixture("case-gnosis-21"), "--rpc-url", "ws://127.0.0.1:9"], /--rpc-url must be an http\(s\) URL/],
      [["validate", "--network", "gnosis"], /validate needs --case, --metaevidence or --evidence/],
      [["validate", "--case", fixture("case-gnosis-21")], /--network is required for validate/],
      [["validate", "--case", fixture("case-gnosis-21"), "--network", "gnosis", "--from", "0x000000000000000000000000000000000000dEaD"], /unknown flag --from for validate/],
      [["evidence", "--evidence-uri", "/ipfs/QmX1111111111111111111111111111111111111111111", "--rpc-url", DEAD_RPC], /evidence needs --dispute <dispute id> or --creation-tx <hash>/],
      [["evidence", "--evidence-uri", "ipfs://QmX1111111111111111111111111111111111111111111", "--rpc-url", DEAD_RPC, "--dispute", "1"], /--evidence-uri uses the ipfs:\/\/ scheme/],
      [["evidence", "--evidence-uri", "/ipfs/QmX1111111111111111111111111111111111111111111", "--rpc-url", DEAD_RPC, "--dispute", "0x10"], /--dispute must be a decimal integer/],
      [["evidence", "--evidence-uri", "/ipfs/QmX1111111111111111111111111111111111111111111", "--rpc-url", DEAD_RPC, "--creation-tx", `0x${"g".repeat(64)}`], /--creation-tx must be a transaction hash/],
      [["evidence", "--evidence", fixture("evidence-valid"), "--rpc-url", DEAD_RPC, "--dispute", "1"], /unknown flag --evidence for evidence/],
      [["receipt", "--tx", "0x1234", "--rpc-url", DEAD_RPC], /--tx must be a transaction hash/],
    ];
    await Promise.all(cases.map(async ([args, error]) => {
      const output = assertCleanError(await run(...args), 64, "usage");
      assert.match(output.error, error, args.join(" "));
      assert.match(output.usage, /^usage: prepare-v1-dispute\.ts/);
    }));
  });

  it("--human is a switch; flags appear once; the command set is exactly the documented one", () => {
    const args = h.parseArgs("preflight", ["--human", "--case", "c.json", "--rpc-url", "http://x"]);
    assert.equal(args.get("--human"), true);
    assert.throws(() => h.parseArgs("preflight", ["--case", "c.json", "--rpc-url", "http://x", "--human", "yes"]), /unexpected argument "yes"/);
    assert.throws(() => h.parseArgs("preflight", ["--case", "c.json", "--rpc-url", "http://x", "--human=yes"]), /takes no value/);
    assert.throws(() => h.parseArgs("quote", ["--case", "a", "--case", "b", "--rpc-url", "http://x"]), /more than once/);
    assert.deepEqual(Object.keys(h.COMMAND_FLAGS).sort(), [...COMMANDS].sort());
    for (const flags of Object.values(h.COMMAND_FLAGS)) {
      for (const forbidden of ["--to", "--data", "--calldata", "--private-key", "--mnemonic", "--address", "--evidence-group"]) {
        assert.ok(!flags.value.includes(forbidden), `${forbidden} must not exist: no caller destination, calldata, key or group`);
      }
    }
    assert.equal(h.parseMaxFee("2.25"), 2_250_000_000_000_000_000n);
    assert.equal(h.parseDecimalId("007", "--dispute"), 7n);
  });

  it("an RPC that cannot be reached is exit 1 / network, with credentials redacted", async () => {
    for (const rpc of ["http://user:secret@127.0.0.1:9/v2/SECRETKEY", "http://127.0.0.1:9/v2/SECRETKEY?apikey=QUERYKEY"]) {
      const result = await run("quote", "--case", fixture("case-gnosis-21"), "--rpc-url", rpc);
      const output = assertCleanError(result, 1, "network");
      assert.match(output.error, /could not read the chain ID/);
      for (const secret of ["SECRETKEY", "secret", "QUERYKEY"]) assert.ok(!result.out.includes(secret), `${secret} leaked: ${result.out}`);
    }
    assert.equal(h.redact("see https://cdn.kleros.link/ipfs/QmX1111111111111111111111111111111111111111111 and https://gnosisscan.io/tx/0xabc"), "see https://cdn.kleros.link/ipfs/QmX1111111111111111111111111111111111111111111 and https://gnosisscan.io/tx/0xabc");
    assert.equal(h.redact("HTTP request failed. URL: https://rpc.example/v2/abcDEF123456"), "HTTP request failed. URL: https://rpc.example/<redacted>");
  });

  it("classifies the node answers seen live: INVALID opcode is a revert, OutOfFunds is a verdict, rate limits are neither", () => {
    const named = (name, message, extra = {}, cause) => Object.assign(new Error(message, { cause }), { name, ...extra });
    // Sepolia publicnode, courts(99) on solc 0.4 KlerosLiquid: -32003 "EVM error: InvalidFEOpcode".
    const invalid = named("ContractFunctionExecutionError", "Transaction creation failed.", {}, named("TransactionRejectedRpcError", "Transaction creation failed.", { code: -32003, details: "EVM error: InvalidFEOpcode" }));
    assert.ok(h.isContractRevert(invalid));
    assert.equal(h.readFailure(invalid, "court 99 does not exist", "reading").kind, "input");
    assert.ok(h.isContractRevert(named("CallExecutionError", "invalid opcode: INVALID")));
    // Gnosis and Sepolia public nodes, an unfunded sender: -32003 "EVM error: OutOfFunds".
    const poor = named("CallExecutionError", "Transaction creation failed.", {}, named("TransactionRejectedRpcError", "x", { code: -32003, details: "EVM error: OutOfFunds" }));
    assert.ok(!h.isContractRevert(poor) && h.isTransactionVerdict(poor));
    const limited = named("ContractFunctionExecutionError", "x", {}, named("LimitExceededRpcError", "rate limited", { code: -32005 }));
    assert.ok(!h.isContractRevert(limited) && !h.isTransactionVerdict(limited));
    assert.equal(h.readFailure(limited, "does not exist", "reading courts(99)").kind, "network");
  });

  it("the .ts helper has no shebang and never builds a wallet client or reads a key", () => {
    assert.ok(!helper.startsWith("#!"));
    for (const forbidden of [/createWalletClient/, /privateKeyToAccount|mnemonicToAccount/, /sendTransaction|sendRawTransaction|writeContract/, /process\.env\.(PRIVATE|EVM|MNEMONIC)/]) {
      assert.doesNotMatch(helper, forbidden);
    }
  });
});

// Clean and lean: every transaction comes from the helper, never from hand-built calls.
describe("kleros-v1-create-dispute clean and lean", () => {
  const files = [["SKILL.md", skill], ["case-format.md", caseFormat], ["after-creation.md", afterCreation]];
  it("stays within the 5,000-token budget a host re-attaches after compaction", () => {
    assert.ok(skill.length <= 20_000, `SKILL.md is ${skill.length} chars; keep it at or under 20,000 (about 5,000 tokens)`);
  });
  it("never sends a host to build a transaction by hand", () => {
    assert.match(skill, /Never build a transaction by hand instead/);
    assert.ok(!fs.existsSync(path.join(skillDir, "references", "contract-calls.md")), "no hand-built call recipes");
    for (const [name, text] of files) {
      for (const [, file] of text.matchAll(/references\/([\w-]+\.md)/g)) assert.ok(fs.existsSync(path.join(skillDir, "references", file)), `${name} links missing references/${file}`);
    }
  });
  it("sends evidence with the case, urgently, without a hard-coded floor", () => {
    assert.match(skill, /\*\*Evidence goes with the case\.\*\*/);
    assert.match(skill, /\*\*Evidence is urgent once the case exists\.\*\*/);
    assert.match(skill, /that one approval covers both/);
    assert.match(skill, /Do not hard-code a duration/);
    assert.doesNotMatch(skill, /at least 5 minutes|count on at least/i, "V1 evidence periods can be 30 seconds");
  });
  it("uses the house wording (the user, not an operator) and no absolute paths", () => {
    for (const [name, text] of files) {
      for (const word of ["operator", "the model"]) assert.ok(!text.includes(word), `${name} must not mention ${word}`);
      assert.doesNotMatch(text, /\/(Users|home)\/[\w.-]+\//, `${name} must not carry an absolute home path`);
    }
  });
});
