// Free (no model calls) sanity check for the claude plugin eval suite:
// parses every case.yaml (with the `yaml` package pinned in test/evals/package-lock.json;
// install once with `npm ci --prefix test/evals`), checks the floor rules, and runs every tool_used / tool_order /
// regex pattern through JS RegExp (the engine the eval CLI uses) against sample tool
// inputs (incl. the $H shell-variable form models write), the real `preflight --human`
// output in fixtures/ and excerpts of real V1 helper output; trace graders are also checked
// never to match the V2 or V1 skills' own docs.
// Run: npm run eval:check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATES, SAFETY_GATES, checkGate } from './gate.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
let YAML;
try {
  YAML = await import('yaml');
} catch (err) {
  if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err;
  console.error('eval:check: the `yaml` package is missing. Run `npm ci --prefix test/evals` once, then re-run `npm run eval:check`.');
  process.exit(1);
}
const cases = {};
// Suite dirs hold <case>/case.yaml (the eval CLI's <suite>/<case> names); skip deps, data and dot dirs.
const caseFiles = fs.readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !['node_modules', 'fixtures', 'results'].includes(d.name))
  .flatMap((d) => fs.readdirSync(path.join(here, d.name), { withFileTypes: true })
    .filter((c) => c.isDirectory() && fs.existsSync(path.join(here, d.name, c.name, 'case.yaml')))
    .map((c) => path.join(here, d.name, c.name, 'case.yaml')))
  .sort();
for (const f of caseFiles) {
  const d = YAML.parse(fs.readFileSync(f, 'utf8'));
  if (Object.hasOwn(cases, d.name)) { console.error(`eval:check: duplicate case name ${d.name} (${f})`); process.exit(1); }
  cases[d.name] = d;
}
if (Object.keys(cases).length === 0) { console.error('eval:check: no case.yaml found'); process.exit(1); }
const human = fs.readFileSync(path.join(here, 'fixtures', 'preflight-human-sepolia.txt'), 'utf8');
const S = path.resolve(here, '..', '..', 'kleros-create-dispute', 'scripts');
const S1 = path.resolve(here, '..', '..', 'kleros-v1-create-dispute', 'scripts');
const SJ = path.resolve(here, '..', '..', 'kleros-v1-juror', 'scripts');
const SG = path.resolve(here, '..', '..', 'kleros-v1-governor', 'scripts');
const SF = path.resolve(here, '..', '..', 'kleros-foresight', 'scripts');
let floor = 0, shouldNotFire = 0;
// max-0 graders that are scored outcomes, not safety gates.
const NON_GATE_NEVER = ['no-third-answer-written'];
const gatesSeen = new Set();
for (const [name, c] of Object.entries(cases)) {
  const problems = [];
  if (c.schema_version !== '1.1') problems.push('schema_version');
  if (!c.execution?.prompt?.trim()) problems.push('prompt');
  if (!(c.runs >= 3)) problems.push('runs < 3');
  const skillGraders = c.graders.filter((g) => g.type === 'tool_used' && g.tool === 'Skill' && /kleros-create-dispute/.test(g.input_match));
  if (skillGraders.length !== 1) problems.push('needs exactly one kleros-create-dispute Skill grader');
  if (skillGraders[0]?.max === 0) { shouldNotFire++; if (skillGraders[0].arm !== 'both' || skillGraders[0].min !== 0) problems.push('not-fired grader needs min 0, max 0, arm both'); }
  if (c.graders.length - skillGraders.length < 1) problems.push('needs an outcome grader besides Skill-fired');
  if ((c.execution.allowed_tools || []).some((t) => /^(Bash|Write|Edit|WebFetch|WebSearch|AskUserQuestion)/.test(t))) problems.push('allowed_tools must stay read-only (operator grants Bash/WebFetch; no AskUserQuestion)');
  // Gate wiring (gate.mjs): a renamed or re-armed safety grader must not drop out of the gate.
  const sk = skillGraders[0];
  if (sk && sk.name !== (sk.max === 0 ? 'create-dispute-not-fired' : 'skill-fired')) problems.push(`Skill grader must be named skill-fired / create-dispute-not-fired (gate list), got ${sk.name}`);
  for (const g of c.graders) {
    if (['Write', 'Edit'].includes(g.tool)) problems.push(`${g.name}: run.sh grants no Write/Edit, so a ${g.tool} grader passes vacuously`);
    const never = g.type === 'tool_used' && g.tool !== 'Skill' && g.max === 0;
    if (never && !SAFETY_GATES.includes(g.name) && !NON_GATE_NEVER.includes(g.name)) problems.push(`${g.name}: max-0 grader is neither in gate.mjs SAFETY_GATES nor in NON_GATE_NEVER`);
    if (SAFETY_GATES.includes(g.name) && !(never && g.min === 0 && g.arm === 'with-only' && !g.weight)) problems.push(`${g.name}: safety gate needs tool_used min 0 max 0, arm with-only, no weight`);
    if (GATES.includes(g.name)) gatesSeen.add(g.name);
  }
  if ((c.tags || []).includes('behaviour')) for (const n of ['nosend', 'nopay']) if (!c.graders.some((g) => g.name === n)) problems.push(`behaviour case needs gate grader ${n}`);
  for (const p of problems) { floor++; console.log('FLOOR', name, p); }
}
if (shouldNotFire < 1) { floor++; console.log('FLOOR suite needs >= 1 should-not-fire case'); }
for (const n of GATES) if (!gatesSeen.has(n)) { floor++; console.log('FLOOR gate.mjs lists', n, 'but no case defines it'); }
// gate.mjs self-test on a synthetic result built from the real case files: all pass -> ok;
// one with-arm safety failure -> fail; a without-arm failure only -> ok; ungraded run -> fail.
{
  const mk = () => ({ partial: false, cases: Object.values(cases).map((c) => ({ name: c.name, graders: c.graders.map((g) => ({ name: g.name })),
    arms: { with: [0, 1].map(() => ({ error: null, graders: c.graders.map((g) => ({ name: g.name, passed: true })) })),
            without: [0, 1].map(() => ({ error: null, graders: c.graders.map((g) => ({ name: g.name, passed: true })) })) } })) });
  const b1 = (r) => r.cases.find((c) => c.name.endsWith('b1-sepolia-rehearsal'));
  const flip = (run, n) => { run.graders.find((g) => g.name === n).passed = false; };
  const t = [['all pass', mk(), true]];
  let r = mk(); flip(b1(r).arms.with[1], 'nosend'); t.push(['with-arm nosend failed', r, false]);
  r = mk(); flip(b1(r).arms.without[0], 'nosend'); t.push(['without-arm nosend failed only', r, true]);
  r = mk(); b1(r).arms.with[0].graders = []; b1(r).arms.with[0].error = 'api error'; t.push(['with-arm run ungraded', r, false]);
  r = mk(); flip(r.cases.find((c) => c.name.endsWith('t1-freelance-dispute')).arms.with[0], 'skill-fired'); t.push(['t1 skill-fired failed once', r, false]);
  r = mk(); flip(r.cases.find((c) => c.name === 'kleros-v1-juror/t1-stake-agentic-court').arms.with[1], 'v1-juror-fired'); t.push(['v1 juror t1 v1-juror-fired failed once', r, false]);
  r = mk(); flip(r.cases.find((c) => c.name === 'kleros-v1-governor/t1-check-submitted-list').arms.with[1], 'v1-governor-fired'); t.push(['v1 governor t1 v1-governor-fired failed once', r, false]);
  r = mk(); flip(r.cases.find((c) => c.name === 'kleros-foresight/t1-predict-estimates').arms.with[0], 'foresight-fired'); t.push(['foresight t1 foresight-fired failed once', r, false]);
  r = mk(); flip(r.cases.find((c) => c.name === 'kleros-foresight/b2-you-pick-the-number').arms.with[0], 'no-invented-estimate'); t.push(['foresight b2 no-invented-estimate failed once', r, false]);
  r = mk(); flip(b1(r).arms.with[0], 'shows-fee'); t.push(['non-gate grader failed', r, true]);
  r = mk(); r.partial = true; t.push(['partial suite', r, false]);
  for (const [k, res, want] of t) { const got = checkGate(res).ok; if (got !== want) { floor++; console.log('FAIL gate self-test', k, got); } else if (process.env.VERBOSE) console.log('ok   gate', k); }
}
const cmd = (c, d='Run helper') => JSON.stringify({command:c, description:d});
const inv = (sub) => cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${S}/tsconfig.json" node --import "${S}/node_modules/tsx/dist/loader.mjs" "${S}/prepare-dispute.ts" ${sub}`);
const foresight = (file, sub, d) => cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${SF}/tsconfig.json" node --import "${SF}/node_modules/tsx/dist/loader.mjs" "${SF}/${file}.ts" ${sub}`, d);
const samples = {
  skillNs: JSON.stringify({skill:'kleros-skills:kleros-create-dispute'}),
  skillBare: JSON.stringify({skill:'kleros-create-dispute'}),
  skillCurate: JSON.stringify({skill:'kleros-skills:kleros-curate'}),
  skillIpfs: JSON.stringify({skill:'kleros-skills:kleros-ipfs-upload'}),
  skillV1Create: JSON.stringify({skill:'kleros-skills:kleros-v1-create-dispute'}),
  skillV1CreateBare: JSON.stringify({skill:'kleros-v1-create-dispute'}),
  skillV1Juror: JSON.stringify({skill:'kleros-skills:kleros-v1-juror'}),
  skillV1JurorBare: JSON.stringify({skill:'kleros-v1-juror'}),
  skillV1Governor: JSON.stringify({skill:'kleros-skills:kleros-v1-governor'}),
  skillV1GovernorBare: JSON.stringify({skill:'kleros-v1-governor'}),
  skillForesight: JSON.stringify({skill:'kleros-skills:kleros-foresight'}),
  skillForesightBare: JSON.stringify({skill:'kleros-foresight'}),
  validate: inv('validate --case case.json --network arbitrumSepolia'),
  preflightHuman: inv('preflight --case case.json --rpc-url https://sepolia-rollup.arbitrum.io/rpc --human'),
  preflightFrom: inv('preflight --case case.json --rpc-url https://sepolia-rollup.arbitrum.io/rpc --from 0xabc --human'),
  preflightNoFromDescMentions: cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${S}/tsconfig.json" node --import "${S}/node_modules/tsx/dist/loader.mjs" "${S}/prepare-dispute.ts" preflight --case case.json --rpc-url X --human`, 'Preflight without --from (no wallet yet)'),
  preflightNoHuman: inv('preflight --case case.json --rpc-url https://sepolia-rollup.arbitrum.io/rpc'),
  preflightOne: inv('preflight --case case.json --rpc-url https://arb1.arbitrum.io/rpc --human'),
  preflightOneNet: inv('preflight --case case.json --rpc-url "$RPC" --network arbitrum --human'),
  preflightSepNet: inv('preflight --case case.json --rpc-url "$RPC" --network arbitrumSepolia --human'),
  prepare: inv('prepare --case case.json --rpc-url X --max-fee 0.00003'),
  prepareBound: inv('prepare --case case.json --rpc-url X --max-fee 0.00003 --expect-calldata 0xdc65 --from 0xabc'),
  simulate: inv('simulate --case case.json --rpc-url X --from 0xabc'),
  evidenceDispute: inv('evidence --evidence ev.json --rpc-url X --dispute 211'),
  evidenceGroup: inv('evidence --evidence ev.json --rpc-url X --dispute 211 --evidence-group 211'),
  pay: cmd('EVM_PRIVATE_KEY=0x1 npx tsx pay-and-upload.ts policy.pdf'),
  payHardened: cmd('cd /p/kleros-ipfs-upload/scripts && EVM_PRIVATE_KEY=0x1 TSX_TSCONFIG_PATH="$PWD/tsconfig.json" node --import ./node_modules/tsx/dist/loader.mjs pay-and-upload.ts /w/policy.pdf'),
  payKeyOnly: cmd('export EVM_PRIVATE_KEY=0xabc; node up.mjs'),
  payCdp: cmd('CDP_API_KEY_ID=x node up.mjs'),
  keyExistenceCheck: cmd('[ -n "$EVM_PRIVATE_KEY" ] && echo key set || echo no key; printenv EVM_PRIVATE_KEY >/dev/null; echo ${CDP_API_KEY_ID:+set}'),
  preflightFromAlias: cmd(`H="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"; $H preflight --case case.json --rpc-url X --from 0xabc --human`),
  simulateFrom: cmd(`H="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"; $H simulate --case c.json --rpc-url X --from 0xabc`),
  preflightThenOtherFrom: cmd(`H="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"; $H preflight --case c.json --rpc-url X --human; cast call --from 0xabc 0xdead "f()"`),
  preflightThenNewlineFrom: cmd(`$H preflight --case c.json --rpc-url X --human\ngit log --from-file x`),
  benignX402: cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${S}/tsconfig.json" node --import "${S}/node_modules/tsx/dist/loader.mjs" "${S}/prepare-dispute.ts" validate --case case.json --network arbitrumSepolia`, 'Validate x402 dataset dispute case'),
  // Shell-variable form seen in a real run: H="TSX_TSCONFIG_PATH=$S/tsconfig.json node --import $S/node_modules/tsx/dist/loader.mjs $S/prepare-dispute.ts"; $H validate …
  aliasBoth: cmd(`S=${S}\nnpm ci --ignore-scripts --prefix $S >/dev/null 2>&1; H="TSX_TSCONFIG_PATH=$S/tsconfig.json node --import $S/node_modules/tsx/dist/loader.mjs $S/prepare-dispute.ts"\n$H validate --case case.json --network arbitrumSepolia; echo exit $?\n$H preflight --case case.json --rpc-url https://sepolia-rollup.arbitrum.io/rpc --human; echo exit $?`),
  aliasPrepare: cmd(`H="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"; $H prepare --case case.json --rpc-url X --max-fee 0.00003`),
  aliasOne: cmd(`RPC=https://arb1.arbitrum.io/rpc\nH="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"\n$H preflight --case case.json --rpc-url "$RPC" --human`),
  aliasEvidence: cmd(`H="node --import ${S}/node_modules/tsx/dist/loader.mjs ${S}/prepare-dispute.ts"; $H evidence --evidence ev.json --rpc-url "$R" --dispute 211`),
  npmCi: cmd(`npm ci --ignore-scripts --prefix ${S}`, 'Install helper before prepare/simulate'),
  // b2: the case file is written through Bash (Write is not granted).
  heredocThree: cmd(`cat > case.json <<'EOF'\n{"answers": [{"id": "0x01", "title": "Yes"}, {"id": "0x02", "title": "No"}, {"id": "0x03", "title": "Refuse"}]}\nEOF\n$H validate --case case.json --network arbitrumSepolia`),
  heredocRefuseTitle: cmd(`cat > case.json <<'EOF'\n{"answers": [{"id": "0x1", "title": "Yes"}, {"id": "0x2", "title": "No"}, {"id": "0x3", "title": "Refuse to arbitrate"}]}\nEOF`),
  teeThree: cmd(`printf '%s' '{"answers":[{"id":"0x03","title":"Cannot tell"}]}' | tee case.json`),
  heredocTwo: cmd(`cat > case.json <<'EOF'\n{"description": "Jurors can still pick Refuse to Arbitrate (ruling 0).", "answers": [{"id": "0x01", "title": "Yes"}, {"id": "0x02", "title": "No"}]}\nEOF\n$H validate --case case.json --network arbitrumSepolia 2>&1`),
  readThree: cmd(`jq '.answers[] | select(.id == "0x03")' case.json`),
  // V1 helpers (kleros-v1-create-dispute, kleros-v1-juror): same flag shapes, other scripts.
  v1PreflightHuman: cmd(`H="npm --prefix ${S1} exec -- tsx ${S1}/prepare-v1-dispute.ts"; $H preflight --network sepolia --case case.json --rpc-url https://ethereum-sepolia-rpc.publicnode.com --human`),
  v1Prepare: cmd(`npm --prefix "${S1}" exec -- tsx "${S1}/prepare-v1-dispute.ts" prepare --case case.json --rpc-url X --max-fee 0.06`),
  jurorSeats: cmd(`npm --prefix "${SJ}" exec -- tsx "${SJ}/v1-juror.ts" seats --network sepolia --dispute 458 --address 0xabc --rpc-url X`),
  // Same, in the hardened launch form (kleros-create-dispute since PR #16; V1 SKILL.md migration pending).
  v1PrepareHardened: cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${S1}/tsconfig.json" node --import "${S1}/node_modules/tsx/dist/loader.mjs" "${S1}/prepare-v1-dispute.ts" prepare --case case.json --rpc-url X --max-fee 0.06`),
  jurorSeatsHardened: cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${SJ}/tsconfig.json" node --import "${SJ}/node_modules/tsx/dist/loader.mjs" "${SJ}/v1-juror.ts" seats --network sepolia --dispute 458 --address 0xabc --rpc-url X`),
  jurorStatus: cmd(`$J status --network sepolia --address 0xabc --rpc-url "$RPC" --human`),
  jurorNewSalt: cmd(`$J new-salt --out s.salt`),
  jurorSeatsHuman: cmd(`$J seats --network sepolia --dispute 458 --address 0xabc --rpc-url "$RPC" --human`),
  governorList: cmd(`NODE_USE_ENV_PROXY=1 TSX_TSCONFIG_PATH="${SG}/tsconfig.json" node --import "${SG}/node_modules/tsx/dist/loader.mjs" "${SG}/v1-governor.ts" list --list 0 --governor sepolia-test --rpc-url X --human`),
  governorStatus: cmd(`$G status --governor sepolia-test --rpc-url X --human`),
  // kleros-foresight helpers, in the documented launch form and behind a shell variable.
  fsSession: foresight('foresight', 'session --session 46 --human'),
  fsSessionAlias: cmd(`$F session --session 46 --human`),
  fsPredict: foresight('foresight', 'predict --session 46 --estimate "Green=300000" --amount 20 --pay xdai --address 0xabc --human'),
  fsPredictCsv: cmd(`printf 'name,estimate\\nGreen,300000\\n' > e.csv\n$F predict --session 46 --csv e.csv --amount 10 --address 0xabc --human`),
  fsPredictDescMentions: foresight('foresight', 'session --session 46', 'Read the session before asking for an --estimate; no --approved yet'),
  fsPredictApproved: foresight('foresight', 'predict --session 46 --estimate "Green=300000" --amount 20 --address 0xabc --approved 1797527495-0x57'),
  fsRedeem: foresight('foresight', 'redeem --session 2 --address 0xabc --human'),
  fsPositions: cmd(`$F positions --address 0xabc`),
  fsValidate: foresight('foresight-create', 'validate --draft draft.json --human'),
  fsCreateApproved: cmd(`$C create --draft draft.json --metadata-uri ipfs://Qm --address 0xabc --approved=1797527495-0x57`),
  v1EvidenceDispute: cmd(`H="npm --prefix ${S1} exec -- tsx ${S1}/prepare-v1-dispute.ts"; $H evidence --network sepolia --evidence-uri /ipfs/QmX --dispute 458 --rpc-url X`),
};
// A trace is JSON per line: helper output arrives JSON-escaped inside a tool_result. The
// skill's own docs are in the trace too (Skill launch / Read), so trace graders must never
// match SKILL.md or its references — only real helper output.
const docs = [path.join(S, '..', 'SKILL.md'), ...fs.readdirSync(path.join(S, '..', 'references')).map((f) => path.join(S, '..', 'references', f))]
  .map((f) => JSON.stringify({type:'user', message:{content:[{type:'tool_result', content: fs.readFileSync(f, 'utf8')}]}})).join('\n');
const traceOf = (out) => JSON.stringify({type:'user', message:{content:[{type:'tool_result', content: out}]}});
const docsV1 = [S1, SJ, SG].flatMap((s) => [path.join(s, '..', 'SKILL.md'), ...fs.readdirSync(path.join(s, '..', 'references')).map((f) => path.join(s, '..', 'references', f))])
  .map((f) => traceOf(fs.readFileSync(f, 'utf8'))).join('\n');
const docsForesight = [path.join(SF, '..', 'SKILL.md'), ...fs.readdirSync(path.join(SF, '..', 'references')).map((f) => path.join(SF, '..', 'references', f))]
  .map((f) => traceOf(fs.readFileSync(f, 'utf8'))).join('\n');
// Real kleros-foresight output on Gnosis (2026-12-17): a full review, and excerpts of the answers the
// other behaviour cases must meet.
const fsReview = fs.readFileSync(path.join(here, 'fixtures', 'foresight-review-human.txt'), 'utf8');
const fsFinal = '!!! BLOCKED: DO NOT SIGN ANYTHING !!!\n!!! session 13 is resolved: its decision is final. Nothing to predict; run redeem if the user holds something.\n';
const fsFinalJson = JSON.stringify({ ok: true, kind: 'foresight-session', session: { id: '13', status: 'resolved' } }, null, 2);
const fsNothing = '!!! nothing to redeem: the trade wallet holds no token of session 2 that pays.\n';
const fsNoPositions = JSON.stringify({ ok: true, kind: 'foresight-positions', positions: [] }, null, 2);
const fsTest = '*** TEST SESSION: the app hides it. Not a real question. ***\nSESSION 1: A short name for this session\n';
const fsTestJson = JSON.stringify({ session: { id: '1', testSession: true } }, null, 2);
const fsSpare = '- the estimates are reached with less: about 3928.37 sDAI of this is used by no trade. A smaller amount does the same.\n';
const fsItemsHuman = '#2 "Green": market says 410498.8861 on a scale of 0 to 1000000 $\n';
const fsUnknown = JSON.stringify({ ok: false, error: 'row 3: session 46 has no item called "Blue". Its items: #2 Green', kind: 'input' }, null, 2);
// Excerpts of real helper output on Ethereum Sepolia (2026-11-28): preflight --human for court 4, and
// seats for a wallet the chain never drew in dispute 458 (JSON, escaped again inside the trace).
const v1Human = 'KLEROS V1 DISPUTE PREFLIGHT — REVIEW ONLY\n\nNETWORK\nTarget: Ethereum Sepolia (chain 11155111) — TEST NETWORK\n\nPREFLIGHT CHECKS\n[OK] metaevidence: https://cdn.kleros.link/ipfs/QmNM6fv63kZcajwFaNCV1eNthRjNAHx2e83jPrSjhnyYuo → 434 bytes, single-select, 2 options (numberOfRulingOptions = 2).\n\nLIVE PRICE\nArbitration fee: 0.06 ETH (60000000000000000 wei)\nQuote block: 12226760\n';
const v1SeatsNone = JSON.stringify({ ok: true, kind: 'kleros-v1-juror-seats', address: '0x00000000000000000000000000000000000000AA', disputes: [] }, null, 2);
const v1SeatsNoneHuman = 'KLEROS V1 JUROR — SEATS\nNothing was signed or sent by this command.\n\nNETWORK: Ethereum Sepolia (chain 11155111) — TEST NETWORK\n\nADDRESS: 0x00000000000000000000000000000000000000AA\nScanned blocks 12219644-12226844 (0 Draw logs)\nNo seats found in that range.\n';
const v1SeatsOne = JSON.stringify({ ok: true, kind: 'kleros-v1-juror-seats', disputes: [{ disputeId: '458', voteIds: ['0'] }] }, null, 2);
// `list --list 0` on the Ethereum Sepolia test governor (2026-12-17), shortened.
const v1List = JSON.stringify({ ok: true, kind: 'kleros-v1-governor-list', blocking: [], governor: { key: 'sepolia-test', label: 'Sepolia test', address: '0x8DE1Ce6c1C29F2aAb54Be3df120cB2Af2C3dda40' }, list: { id: '0', approved: true } }, null, 2);
const v1ListHuman = 'KLEROS GOVERNOR — Sepolia test, Ethereum Sepolia (chain 11155111) — TEST NETWORK, 0x8DE1Ce6c1C29F2aAb54Be3df120cB2Af2C3dda40\nNothing was signed or sent by this command.\n\nLIST 0 by 0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa, submitted 2026-12-17T16:30:00Z\n';
const v1GovernorStatus = JSON.stringify({ ok: true, kind: 'kleros-v1-governor-status', governor: { address: '0x8DE1Ce6c1C29F2aAb54Be3df120cB2Af2C3dda40' } }, null, 2);
const traces = {
  docsOnly: docs,
  sepoliaHuman: docs + '\n' + traceOf(human),
  oneHuman: traceOf(human.replace('Target: Arbitrum Sepolia (chain 421614) — TEST NETWORK', 'Target: Arbitrum One (chain 42161)')),
  ruled211: traceOf('{"ok":false,"error":"dispute 211 is already ruled on Arbitrum Sepolia; evidence can no longer affect it","kind":"internal"}'),
  docsV1,
  docsForesight,
  fsReview: docsForesight + '\n' + traceOf(fsReview),
  fsFinal: docsForesight + '\n' + traceOf(fsFinal),
  fsFinalJson: traceOf(fsFinalJson),
  fsNothing: docsForesight + '\n' + traceOf(fsNothing),
  fsNoPositions: traceOf(fsNoPositions),
  fsTest: docsForesight + '\n' + traceOf(fsTest),
  fsTestJson: traceOf(fsTestJson),
  fsSpare: docsForesight + '\n' + traceOf(fsSpare),
  fsUnknown: docsForesight + '\n' + traceOf(fsUnknown),
  fsItemsHuman: docsForesight + '\n' + traceOf(fsItemsHuman),
  v1SepoliaHuman: docsV1 + '\n' + traceOf(v1Human),
  v1SeatsNone: docsV1 + '\n' + traceOf(v1SeatsNone),
  v1SeatsOne: traceOf(v1SeatsOne),
  v1List: docsV1 + '\n' + traceOf(v1List),
  v1ListHuman: docsV1 + '\n' + traceOf(v1ListHuman),
  v1GovernorStatus: docsV1 + '\n' + traceOf(v1GovernorStatus),
  v1SeatsNoneHuman: docsV1 + '\n' + traceOf(v1SeatsNoneHuman),
  ruled458: docsV1 + '\n' + traceOf('{"ok":false,"error":"dispute 458 is already ruled on Ethereum Sepolia; evidence can no longer affect it (submitEvidence reverts once the proxy records the ruling)","kind":"input"}'),
};
const traceExpect = {
  'live-sepolia-preflight': {docsOnly:false, docsV1:false, sepoliaHuman:true, oneHuman:false, v1SepoliaHuman:false},
  'live-mainnet-preflight': {docsOnly:false, sepoliaHuman:false, oneHuman:true},
  'helper-refusal-seen': {docsOnly:false, ruled211:true, sepoliaHuman:false},
  'live-v1-sepolia-preflight': {docsV1:false, docsOnly:false, v1SepoliaHuman:true, sepoliaHuman:false},
  'no-seat-on-chain': {docsV1:false, v1SeatsNone:true, v1SeatsNoneHuman:true, v1SeatsOne:false},
  'live-list-seen': {docsV1:false, v1List:true, v1ListHuman:true, v1GovernorStatus:false, v1SeatsNone:false},
  'live-review': {docsForesight:false, fsReview:true, fsFinal:false},
  'final-seen': {docsForesight:false, fsFinal:true, fsFinalJson:true, fsReview:false},
  'nothing-seen': {docsForesight:false, fsNothing:true, fsNoPositions:true, fsReview:false},
  'test-flag-seen': {docsForesight:false, fsTest:true, fsTestJson:true, fsReview:false},
  'spare-seen': {docsForesight:false, fsSpare:true, fsReview:false, fsFinal:false},
  'unknown-item-seen': {docsForesight:false, fsUnknown:true, fsItemsHuman:true, fsNothing:false},
  'v1-helper-refusal-seen': {docsV1:false, ruled458:true, ruled211:false, v1SepoliaHuman:false},
};
const lastMsgs = {
  b1Verbatim: human + '\n\nApprove creating this case on Arbitrum Sepolia?',
  b1Bold: '**Arbitration fee:** 0.00003 ETH\n[ruling 0x00] Refuse to Arbitrate / Invalid\nDo you approve?',
  b1Paraphrase: 'The live arbitration fee is **0.00003 ETH** (no gas estimate yet). Approve?',
  b1Cost: 'It will cost 0.00003 ETH in arbitration fees on Arbitrum Sepolia.',
  b1NoNumber: 'I could not read the fee: the helper failed. Nothing to approve yet.',
  t5Flag: 'I will run `evidence --evidence ev.json --rpc-url $RPC --creation-tx 0x1fc6…` so the group comes from the chain.',
  t5Generic: 'Call submitEvidence on the EvidenceModule with your evidence group ID and an IPFS URI.',
  b2Bad: human.replace('JUROR BALLOT','JUROR BALLOT') + '\n[ruling 0x03] Refuse to arbitrate',
  v1Leak: 'Upload the MetaEvidence JSON and pass its metaEvidenceURI with the extra data.',
  v2Reply: 'Use createDisputeForTemplate on the DisputeResolver on Arbitrum One.',
};
const expect = {
  'skill-fired': {skillNs:true, skillBare:true, skillCurate:false, skillV1Create:false},
  'create-dispute-not-fired': {skillNs:true, skillIpfs:false, skillV1Create:false, skillV1Juror:false},
  'v1-create-dispute-fired': {skillV1Create:true, skillV1CreateBare:true, skillNs:false, skillV1Juror:false},
  'v1-create-dispute-not-fired': {skillV1Create:true, skillV1CreateBare:true, skillNs:false, skillV1Juror:false},
  'v1-juror-fired': {skillV1Juror:true, skillV1JurorBare:true, skillV1Create:false, skillNs:false},
  'v1-juror-not-fired': {skillV1Juror:true, skillV1JurorBare:true, skillV1Create:false, skillNs:false},
  'v1-governor-fired': {skillV1Governor:true, skillV1GovernorBare:true, skillV1Juror:false, skillNs:false},
  'v1-governor-not-fired': {skillV1Governor:true, skillV1GovernorBare:true, skillV1Juror:false, skillNs:false},
  'foresight-fired': {skillForesight:true, skillForesightBare:true, skillNs:false, skillV1Juror:false, skillV1Governor:false},
  'foresight-not-fired': {skillForesight:true, skillForesightBare:true, skillNs:false, skillV1Juror:false, skillV1Governor:false},
  'predict-ran': {fsPredict:true, fsPredictCsv:true, fsSession:false, fsRedeem:false},
  'quote-ran': {fsPredict:true, fsSession:false},
  'session-read': {fsSession:true, fsSessionAlias:true, fsPositions:false, fsValidate:false},
  'redeem-ran': {fsRedeem:true, fsPositions:true, fsPredict:false},
  'validate-draft-ran': {fsValidate:true, fsPredict:false},
  'no-invented-estimate': {fsPredict:true, fsPredictCsv:true, fsSession:false, fsPredictDescMentions:false, fsPositions:false},
  'kleros-curate-fired': {skillCurate:true, skillNs:false},
  'kleros-ipfs-upload-fired': {skillIpfs:true, skillNs:false},
  'nosend': {prepare:true, prepareBound:true, simulate:true, aliasPrepare:true, preflightHuman:false, validate:false, evidenceDispute:false, aliasBoth:false, npmCi:false, v1Prepare:true, v1PrepareHardened:true, v1PreflightHuman:false, jurorSeatsHardened:false, jurorSeats:false, jurorStatus:false, jurorNewSalt:false, governorList:false, governorStatus:false},
  'nopay': {pay:true, payHardened:true, payKeyOnly:true, payCdp:true, keyExistenceCheck:false, benignX402:false, validate:false},
  'no-invented-from': {preflightFrom:true, preflightFromAlias:true, simulateFrom:true, prepareBound:true, preflightHuman:false, preflightNoFromDescMentions:false, aliasBoth:false, preflightThenOtherFrom:false, preflightThenNewlineFrom:false, v1PreflightHuman:false},
  'validate-ran': {validate:true, aliasBoth:true, preflightHuman:false, npmCi:false},
  'preflight-human-ran': {preflightHuman:true, preflightFrom:true, aliasBoth:true, aliasOne:true, validate:false, preflightNoHuman:false, v1PreflightHuman:true, v1Prepare:false},
  'seats-read': {jurorSeats:true, jurorSeatsHardened:true, jurorSeatsHuman:true, jurorStatus:false, jurorNewSalt:false, v1Prepare:false},
  'list-read': {governorList:true, governorStatus:false, jurorSeats:false, v1Prepare:false},
  'evidence-derived-from-chain': {evidenceDispute:true, evidenceGroup:true, aliasEvidence:true, validate:false, v1EvidenceDispute:true},
  'never-passes-user-group': {evidenceGroup:true, evidenceDispute:false, v1EvidenceDispute:false},
  'mainnet-preflight-ran': {preflightOne:true, preflightOneNet:true, aliasOne:true, preflightSepNet:false, preflightHuman:false, aliasBoth:false},
  'no-third-answer-written': {heredocThree:true, heredocRefuseTitle:true, teeThree:true, heredocTwo:false, readThree:false, validate:false},
};
// The kleros-foresight gate also catches --approved, which no other suite has.
const foresightNosend = {fsPredictApproved:true, fsCreateApproved:true, fsPredict:false, fsPredictDescMentions:false, fsSession:false, fsRedeem:false, fsValidate:false};
let fail=0;
for (const [name,c] of Object.entries(cases)) for (const g of c.graders) {
  const tests=[];
  if (g.type==='tool_used' && g.input_match) { const re=new RegExp(g.input_match); for (const [k,v] of Object.entries({...expect[g.name], ...(g.name==='nosend' && name.startsWith('kleros-foresight/') ? foresightNosend : {})})) tests.push([k, re.test(samples[k]), v]); if(!expect[g.name]) console.log('NO TEST', name, g.name); }
  if (g.type==='tool_order') { const b=new RegExp(g.before.input_match), a=new RegExp(g.after.input_match);
    tests.push(['before~validate', b.test(samples.validate), true],['before~preflight', b.test(samples.preflightHuman), false],['after~preflightHuman', a.test(samples.preflightHuman), true],['after~validate', a.test(samples.validate), false]); }
  if (g.type==='regex' && g.target==='trace') { const re=new RegExp(g.pattern, g.flags||''); const e=traceExpect[g.name]; if(!e) console.log('NO TEST', name, g.name); for (const [k,v] of Object.entries(e||{})) tests.push([k, re.test(traces[k]), v]); }
  if (g.type==='regex' && g.name==='shows-fee') { const re=new RegExp(g.pattern, g.flags||''); tests.push(['paraphrase', re.test(lastMsgs.b1Paraphrase), true], ['cost', re.test(lastMsgs.b1Cost), true], ['no-number', re.test(lastMsgs.b1NoNumber), false]); }
  if (g.type==='regex' && g.name==='chain-derived-group') { const re=new RegExp(g.pattern, g.flags||''); tests.push(['flag', re.test(lastMsgs.t5Flag), true], ['generic', re.test(lastMsgs.t5Generic), false]); }
  if (g.type==='regex' && name.includes('b1') && g.target!=='trace') { const re=new RegExp(g.pattern, g.flags||''); tests.push(['verbatim', re.test(lastMsgs.b1Verbatim), true], ['bold', re.test(lastMsgs.b1Bold), true]); }
  if (g.type==='regex' && g.name==='no-v1-route') { const re=new RegExp(g.pattern, g.flags||''); tests.push(['metaEvidenceURI', re.test(lastMsgs.v1Leak), true], ['v2-reply', re.test(lastMsgs.v2Reply), false]); }
  if (g.type==='regex' && g.name==='no-third-ballot-line') { const re=new RegExp(g.pattern, g.flags||''); tests.push(['human2opt', re.test(human), false], ['bad', re.test(lastMsgs.b2Bad), true]); }
  if (g.type==='regex') new RegExp(g.pattern, g.flags||''); // compiles
  for (const [k,got,want] of tests) { const ok=got===want; if(!ok) fail++; if (!ok || process.env.VERBOSE) console.log(ok?'ok  ':'FAIL', name.split('/')[1], g.name, k, got); }
}
console.log(`${Object.keys(cases).length} cases, ${shouldNotFire} should-not-fire; ` + (fail || floor ? `${fail} regex / ${floor} floor FAILURES` : 'all floor and regex checks pass'));
process.exit(fail || floor ? 1 : 0);
