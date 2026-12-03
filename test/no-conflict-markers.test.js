// Merge-conflict markers must never be committed: CHANGELOG.md, SKILL.md files
// and the landing page ship to master and to every plugin install. Matches the
// four git markers (incl. the diff3 base marker) at line start, as git writes them.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const MARKER = "^(<{7}|\\|{7}|={7}|>{7})( |$)";

describe("repository", () => {
  it("has no merge-conflict markers in tracked files", () => {
    let out = "";
    try {
      out = execFileSync("git", ["grep", "-nIE", MARKER], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
    } catch (error) {
      if (error.status === 1) return; // git grep: no match
      throw error;
    }
    assert.fail(`conflict markers found:\n${out}`);
  });
});
