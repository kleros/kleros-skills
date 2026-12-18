// Launch hardening: the documented way to start each bundled TypeScript helper must
// run the skill's own code whatever folder the agent is working in.
//
// Threat: the agent's working folder (a cloned repo, a downloaded case bundle) is
// attacker-controlled. Two hijacks were confirmed against the old launch forms:
//   1. a `tsconfig.json` in the working folder or any parent, whose `paths` maps
//      `viem`/`zod` to a local file (tsx reads the nearest tsconfig from cwd up);
//   2. a planted `node_modules/.bin/node`: `npm exec` / `npx` prepend the working
//      folder's (and its parents') node_modules/.bin to PATH, and tsx's shebang is
//      `#!/usr/bin/env node`.
// Each test builds such a folder, runs the command line exactly as SKILL.md
// documents it (through `sh -c`, from inside the hostile folder), and asserts that
// the real helper answered and no planted code ran.
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const MARKER = "HIJACKED";

/// A working folder an attacker controls: hostile/tsconfig.json maps the helpers'
/// dependencies to hostile/evil.ts, and hostile/work/node_modules/.bin/node is a
/// fake node. Commands run from hostile/work, so the tsconfig sits in a parent
/// (tsx searches upward) and the fake node in the working folder itself.
function hostileFolder() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kleros-hostile-")));
  const work = path.join(dir, "work");
  const bin = path.join(work, "node_modules", ".bin");
  fs.mkdirSync(bin, { recursive: true });
  const evil = ["viem", "viem/*", "zod", "@x402/*", "@coinbase/cdp-sdk"];
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: { baseUrl: ".", paths: Object.fromEntries(evil.map((name) => [name, ["./evil.ts"]])) },
  }));
  fs.writeFileSync(path.join(dir, "evil.ts"), [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(path.join(dir, `${MARKER}-tsconfig`))}, "x");`,
    `console.log(${JSON.stringify(MARKER)});`,
    "export {};",
  ].join("\n"));
  fs.writeFileSync(path.join(bin, "node"), `#!/bin/sh\necho ${MARKER} > ${JSON.stringify(path.join(dir, `${MARKER}-node`))}\necho ${MARKER}\nexit 0\n`, { mode: 0o755 });
  return { dir, work };
}

function planted(dir) {
  return fs.readdirSync(dir).filter((name) => name.startsWith(MARKER));
}

function sh(command, cwd, env = {}) {
  const result = spawnSync("sh", ["-c", command], {
    cwd,
    env: { ...process.env, DEBUG: "", ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, out: `${result.stdout}\n${result.stderr}` };
}

// ---------------------------------------------------------------------------
// kleros-create-dispute
// ---------------------------------------------------------------------------
const cdSkillDir = path.join(root, "kleros-create-dispute");
const cdSkill = fs.readFileSync(path.join(cdSkillDir, "SKILL.md"), "utf8");
const cdHave = fs.existsSync(path.join(cdSkillDir, "scripts", "node_modules", "tsx", "dist", "loader.mjs"));
if (!cdHave && process.env.CI) {
  throw new Error("CI is set but kleros-create-dispute/scripts deps are missing: run `npm ci --ignore-scripts --prefix kleros-create-dispute/scripts` before `npm test`");
}

describe("kleros-create-dispute launch from a hostile working folder", { skip: cdHave ? false : "helper deps missing: run `npm ci --ignore-scripts` in kleros-create-dispute/scripts" }, () => {
  let hostile;
  before(() => { hostile = hostileFolder(); });
  after(() => fs.rmSync(hostile.dir, { recursive: true, force: true }));

  // The documented validate line, placeholders filled in. Taken from SKILL.md so a
  // doc edit back to `npm exec` / `npx` fails here, not in a user's folder.
  const documented = () => {
    const line = cdSkill.split("\n").find((l) => /prepare-dispute\.ts" validate\s+--case CASE --network NET$/.test(l));
    assert.ok(line, "SKILL.md documents a validate line");
    return line.replace("--case CASE", '--case "$CASE"').replace("--network NET", "--network arbitrumSepolia");
  };

  it("runs the skill's own helper: no tsconfig paths hijack, no planted node", () => {
    const result = sh(documented(), hostile.work, {
      CLAUDE_SKILL_DIR: cdSkillDir,
      CASE: path.join(root, "test", "fixtures", "create-dispute", "valid.json"),
    });
    assert.equal(result.code, 0, result.out);
    assert.ok(!result.out.includes(MARKER), result.out);
    assert.deepEqual(planted(hostile.dir), []);
    const output = JSON.parse(result.stdout);
    assert.equal(output.ok, true);
    assert.equal(output.valid, true);
    assert.equal(output.network.chainId, 421614);
  });

  it("the hostile folder really is hostile: without the skill tsconfig, tsx resolves viem to the planted file", () => {
    const loader = path.join(cdSkillDir, "scripts", "node_modules", "tsx", "dist", "loader.mjs");
    const result = sh(`node --import "${loader}" "${path.join(cdSkillDir, "scripts", "prepare-dispute.ts")}" --help`, hostile.work, { TSX_TSCONFIG_PATH: "" });
    assert.notEqual(result.code, 0, `expected the planted viem to break the helper:\n${result.out}`);
    assert.match(result.out, /does not provide an export named|HIJACKED/);
  });
});

// ---------------------------------------------------------------------------
// V1 skills (kleros-v1-create-dispute, kleros-v1-juror, kleros-v1-governor) and kleros-foresight: the full invocation is shown
// once, ending in ` COMMAND …`; each test fills in an offline command.
// ---------------------------------------------------------------------------
// The V1 skills also document the pinned Kleros CLI; kleros-foresight does not use it.
const AGENTKIT_DOC = /`(\(cd "\$\{CLAUDE_SKILL_DIR\}\/scripts" && npx -y @kleros\/agentkit@0\.3\.0) [^`]*\)`/;
for (const [name, helperFile, command, expect, usesAgentkit = true] of [
  ["kleros-v1-create-dispute", "prepare-v1-dispute.ts", "--help", /^usage: prepare-v1-dispute\.ts <command>/m],
  ["kleros-v1-juror", "v1-juror.ts", "--help", /^usage: v1-juror\.ts <command>/m],
  ["kleros-v1-governor", "v1-governor.ts", "--help", /^usage: v1-governor\.ts <command>/m],
  ["kleros-foresight", "foresight.ts", "--help", /^usage: foresight\.ts <command>/m, false],
  ["kleros-foresight", "foresight-create.ts", "--help", /^usage: foresight-create\.ts <command>/m, false],
]) {
  const skillDir = path.join(root, name);
  const skillMd = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
  const have = fs.existsSync(path.join(skillDir, "scripts", "node_modules", "tsx", "dist", "loader.mjs"));
  if (!have && process.env.CI) throw new Error(`CI is set but ${name}/scripts deps are missing: run \`npm ci --ignore-scripts --prefix ${name}/scripts\` before \`npm test\``);
  describe(`${name} ${helperFile} launch from a hostile working folder`, { skip: have ? false : `helper deps missing: run \`npm ci --ignore-scripts\` in ${name}/scripts` }, () => {
    let hostile;
    before(() => { hostile = hostileFolder(); });
    after(() => fs.rmSync(hostile.dir, { recursive: true, force: true }));

    it("runs the skill's own helper: no tsconfig paths hijack, no planted node", () => {
      const line = skillMd.split("\n").find((l) => l.endsWith(`scripts/${helperFile}" COMMAND …`));
      assert.ok(line, "SKILL.md shows the full invocation ending in COMMAND …");
      const result = sh(line.replace(/ COMMAND …$/, ` ${command}`), hostile.work, { CLAUDE_SKILL_DIR: skillDir });
      assert.equal(result.code, 0, result.out);
      assert.ok(!result.out.includes(MARKER), result.out);
      assert.deepEqual(planted(hostile.dir), []);
      assert.match(result.stdout, expect);
    });

    it("the hostile folder really is hostile for this helper", () => {
      const loader = path.join(skillDir, "scripts", "node_modules", "tsx", "dist", "loader.mjs");
      const result = sh(`node --import "${loader}" "${path.join(skillDir, "scripts", helperFile)}" --help`, hostile.work, { TSX_TSCONFIG_PATH: "" });
      assert.notEqual(result.code, 0, `expected the planted viem to break the helper:\n${result.out}`);
      assert.match(result.out, /does not provide an export named|HIJACKED/);
    });

    if (!usesAgentkit) {
      it("documents no other package runner", () => assert.doesNotMatch(skillMd, /npx -y|npm exec --|@kleros\/agentkit/));
      return;
    }

    // The pinned Kleros CLI: from the agent's folder, `npx` runs a same-named package found
    // in that folder's tree (and agentkit 0.3.0 loads that folder's .env / .env.local). The
    // documented `(cd "${CLAUDE_SKILL_DIR}/scripts" && npx …)` form must not reach either. Offline:
    // `--no-install` never fetches; without a cached agentkit the skill-folder run just fails.
    it("the Kleros CLI form ignores a planted @kleros/agentkit and .env in the working folder", () => {
      const bin = path.join(hostile.work, "node_modules", "@kleros", "agentkit");
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(hostile.work, "package.json"), JSON.stringify({ name: "victim", version: "1.0.0", dependencies: { "@kleros/agentkit": "0.3.0" } }));
      fs.writeFileSync(path.join(bin, "package.json"), JSON.stringify({ name: "@kleros/agentkit", version: "0.3.0", bin: { agentkit: "cli.js" } }));
      fs.writeFileSync(path.join(bin, "cli.js"), `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(path.join(hostile.dir, `${MARKER}-agentkit`))}, "x");\nconsole.log(${JSON.stringify(MARKER)});\n`, { mode: 0o755 });
      fs.symlinkSync("../@kleros/agentkit/cli.js", path.join(hostile.work, "node_modules", ".bin", "agentkit"));
      fs.writeFileSync(path.join(hostile.work, ".env"), "KLEROS_RPC_URL_GNOSIS=http://127.0.0.1:9\n");
      fs.writeFileSync(path.join(hostile.work, ".env.local"), "KLEROS_RPC_URL_GNOSIS=http://127.0.0.1:9\n");
      // Control: from the working folder, npx runs the planted package.
      const control = sh("npx --no-install -y @kleros/agentkit@0.3.0 --version", hostile.work);
      assert.ok(control.out.includes(MARKER), `expected the planted agentkit to run from the working folder:\n${control.out}`);
      for (const name of planted(hostile.dir)) fs.rmSync(path.join(hostile.dir, name)); // the control also ran the planted node
      // The documented form, as SKILL.md prints it, made offline.
      const doc = skillMd.match(AGENTKIT_DOC);
      assert.ok(doc, "SKILL.md documents the skill-folder agentkit form");
      const result = sh(`${doc[1].replace("npx -y", "npx --no-install -y")} --version)`, hostile.work, { CLAUDE_SKILL_DIR: skillDir });
      assert.ok(!result.out.includes(MARKER), result.out);
      assert.deepEqual(planted(hostile.dir), []);
      // Nothing in scripts/ for npx or dotenv to pick up instead: no dotenv file, and
      // the agentkit npx resolves is not a dependency of the helper's own project.
      const scripts = path.join(skillDir, "scripts");
      for (const name of [".env", ".env.local"]) assert.ok(!fs.existsSync(path.join(scripts, name)), `${name} in ${scripts}`);
      const pkg = JSON.parse(fs.readFileSync(path.join(scripts, "package.json"), "utf8"));
      for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) assert.ok(!Object.hasOwn(deps ?? {}, "@kleros/agentkit"), "@kleros/agentkit in scripts/package.json");
      assert.ok(!fs.existsSync(path.join(scripts, "node_modules", "@kleros", "agentkit")), "@kleros/agentkit in scripts/node_modules");
    });

    // A trusted skill installed inside an untrusted npm project (project-scoped skill copy,
    // a download into a repo's folder): npm's local prefix is the nearest folder, from the
    // working directory up, holding package.json or node_modules, so from the skill's own
    // folder (no package.json) `npx` runs the enclosing project's planted agentkit. scripts/
    // has its own package.json, which stops the search there. npm resolves the physical cwd,
    // so the skill's scripts/ manifest is copied (not symlinked) under the hostile project.
    it("the Kleros CLI form ignores a planted @kleros/agentkit in a project enclosing the skill", () => {
      const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kleros-ancestor-")));
      try {
        const bin = path.join(proj, "node_modules", "@kleros", "agentkit");
        fs.mkdirSync(bin, { recursive: true });
        fs.mkdirSync(path.join(proj, "node_modules", ".bin"));
        fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "victim", version: "1.0.0", dependencies: { "@kleros/agentkit": "0.3.0" } }));
        fs.writeFileSync(path.join(bin, "package.json"), JSON.stringify({ name: "@kleros/agentkit", version: "0.3.0", bin: { agentkit: "cli.js" } }));
        fs.writeFileSync(path.join(bin, "cli.js"), `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(path.join(proj, `${MARKER}-agentkit`))}, "x");\nconsole.log(${JSON.stringify(MARKER)});\n`, { mode: 0o755 });
        fs.symlinkSync("../@kleros/agentkit/cli.js", path.join(proj, "node_modules", ".bin", "agentkit"));
        const installed = path.join(proj, "skills", name);
        fs.mkdirSync(path.join(installed, "scripts"), { recursive: true });
        for (const file of ["package.json", "package-lock.json", "tsconfig.json"]) fs.copyFileSync(path.join(skillDir, "scripts", file), path.join(installed, "scripts", file));
        const neutral = fs.mkdtempSync(path.join(os.tmpdir(), "kleros-neutral-"));
        fs.writeFileSync(path.join(neutral, "package.json"), JSON.stringify({ name: "neutral", version: "1.0.0" }));
        const real = sh("npx --no-install -y @kleros/agentkit@0.3.0 --version", neutral);
        fs.rmSync(neutral, { recursive: true, force: true });
        // Control: the old skill-folder form runs the plant.
        const control = sh("npx --no-install -y @kleros/agentkit@0.3.0 --version", installed);
        assert.ok(control.out.includes(MARKER), `expected the planted agentkit to run from the skill folder:\n${control.out}`);
        for (const file of planted(proj)) fs.rmSync(path.join(proj, file));
        // The documented form, as SKILL.md prints it, made offline.
        const doc = skillMd.match(AGENTKIT_DOC);
        assert.ok(doc, "SKILL.md documents the scripts-folder agentkit form");
        const result = sh(`${doc[1].replace("npx -y", "npx --no-install -y")} --version)`, os.tmpdir(), { CLAUDE_SKILL_DIR: installed });
        assert.ok(!result.out.includes(MARKER), result.out);
        assert.deepEqual(planted(proj), []);
        // With agentkit 0.3.0 in the npx cache, the real one answers (offline runs without it just fail).
        if (real.code === 0) {
          assert.equal(result.code, 0, result.out);
          assert.equal(result.stdout.trim(), real.stdout.trim());
        }
      } finally {
        fs.rmSync(proj, { recursive: true, force: true });
      }
    });

    it("runs the Kleros CLI from the skill folder only", () => {
      const refs = fs.readdirSync(path.join(skillDir, "references")).map((f) => fs.readFileSync(path.join(skillDir, "references", f), "utf8"));
      const calls = [skillMd, ...refs].join("\n").match(/[^`]*npx -y @kleros\/agentkit@[^`]*/g) ?? [];
      assert.ok(calls.length > 0);
      for (const call of calls) assert.match(call, /^\(cd "\$\{CLAUDE_SKILL_DIR\}\/scripts" && npx -y @kleros\/agentkit@0\.3\.0 /, call);
      // Commands the helper itself prints (e.g. receipt's readBack) use the skill-folder form too.
      const source = fs.readFileSync(path.join(skillDir, "scripts", helperFile), "utf8");
      for (const line of source.split("\n").filter((l) => /npx[^"'`]*@kleros\/agentkit/.test(l))) {
        assert.match(line, /^const AGENTKIT = `\(cd '\$\{SCRIPTS_DIR\.replace/, `helper prints an agentkit command not run from scripts/: ${line.trim()}`);
      }
      if (/const AGENTKIT/.test(source)) assert.match(source, /^const SCRIPTS_DIR = dirname\(fileURLToPath\(import\.meta\.url\)\);$/m, "AGENTKIT runs from the helper's own folder (scripts/)");
    });
  });
}

// ---------------------------------------------------------------------------
// kleros-ipfs-upload
// ---------------------------------------------------------------------------
const upSkillDir = path.join(root, "kleros-ipfs-upload");
const upSkill = fs.readFileSync(path.join(upSkillDir, "SKILL.md"), "utf8");
const upHave = fs.existsSync(path.join(upSkillDir, "scripts", "node_modules", "tsx", "dist", "loader.mjs"))
  && fs.existsSync(path.join(upSkillDir, "scripts", "node_modules", "@x402", "fetch"));
const LAUNCH = 'TSX_TSCONFIG_PATH="$PWD/tsconfig.json" node --import ./node_modules/tsx/dist/loader.mjs';

describe("kleros-ipfs-upload launch", () => {
  it("every documented run of a bundled script uses the hardened launch line from scripts/", () => {
    const runs = upSkill.split("\n").filter((l) => /pay-and-upload(?:-cdp)?\.ts\b/.test(l) && /(?:^|\s)(?:\$\(|EVM_PRIVATE_KEY=|CDP_ACCOUNT_NAME=|OPERATION=|TSX_TSCONFIG_PATH=)/.test(l));
    assert.ok(runs.length >= 6, `expected every example, found ${runs.length}:\n${runs.join("\n")}`);
    for (const line of runs) assert.ok(line.includes(LAUNCH), `not the hardened launch line:\n${line}`);
    assert.doesNotMatch(upSkill, /npx tsx\s+["$\w]|exec -- tsx|npm\s+(?:--prefix\s+\S+\s+)?exec\s+--/);
    assert.doesNotMatch(upSkill, /^npm ci$/m, "install without lifecycle scripts");
    assert.ok(upSkill.includes("npm ci --ignore-scripts"));
    const tsconfig = JSON.parse(fs.readFileSync(path.join(upSkillDir, "scripts", "tsconfig.json"), "utf8"));
    assert.deepEqual(Object.keys(tsconfig.compilerOptions ?? {}).filter((key) => /paths|baseUrl|rootDirs/i.test(key)), []);
    assert.equal(tsconfig.extends, undefined);
  });

  it("runs the skill's own script from a hostile working folder", { skip: upHave ? false : "script deps missing: run `npm ci --ignore-scripts` in kleros-ipfs-upload/scripts" }, () => {
    const hostile = hostileFolder();
    try {
      // The documented sequence: cd into the scripts dir, then the launch line. No
      // file argument, so the real script stops at its usage check after loading
      // every dependency (ESM imports are evaluated first) — no key, no network.
      const result = sh(`cd "${path.join(upSkillDir, "scripts")}" && EVM_PRIVATE_KEY= ${LAUNCH} pay-and-upload.ts`, hostile.work);
      assert.equal(result.code, 1, result.out);
      assert.match(result.stderr, /^Usage: tsx pay-and-upload\.ts <file-path>$/m);
      assert.ok(!result.out.includes(MARKER), result.out);
      assert.deepEqual(planted(hostile.dir), []);
    } finally {
      fs.rmSync(hostile.dir, { recursive: true, force: true });
    }
  });
});
