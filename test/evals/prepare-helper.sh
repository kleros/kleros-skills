#!/bin/sh
# Operator setup for the behaviour evals (run outside the eval, with network).
# Installs the three helpers (kleros-create-dispute, kleros-v1-create-dispute,
# kleros-v1-juror) from their lockfiles exactly as SKILL.md does (`npm ci --ignore-scripts`),
# then adapts ONLY the gitignored node_modules/.bin entries to the `claude plugin eval` Linux
# sandbox (see test/evals/README.md "Sandbox adaptations"):
#   The eval masks every resolvable symlink inside the plugin tree (deny read+write), and
#   bubblewrap applies the deny to the symlink's TARGET — so .bin/tsx -> tsx/dist/cli.mjs
#   would make cli.mjs itself unreadable. Fix: replace each .bin symlink with a plain-file
#   shell shim. The kleros-create-dispute SKILL.md launch (`node --import
#   <scripts>/node_modules/tsx/dist/loader.mjs`, with NODE_USE_ENV_PROXY=1 inline) needs
#   nothing else: no tsx IPC socket, and Node's fetch uses the sandbox proxy.
# LEGACY (until the V1 skills move to the hardened launch): the V1 SKILL.md files still
# launch `npm --prefix <scripts> exec -- tsx <scripts>/<helper>.ts …` (prepare-v1-dispute.ts,
# v1-juror.ts). For those two helpers only, the tsx shim also
#   - runs `node --import tsx/dist/loader.mjs` (the tsx CLI binds an AF_UNIX IPC socket that
#     the sandbox's seccomp filter refuses: listen EPERM), and
#   - sets NODE_USE_ENV_PROXY=1 (sandboxed Bash has no DNS; Node's fetch ignores
#     HTTP(S)_PROXY by default). The proxy still enforces the domain allowlist.
#   Flags-first, bare `tsx` and `tsx watch` fall through to the stock CLI (not used by the skills).
# A real `npm ci` restores the stock symlinks. Re-run this after any reinstall.
# run.sh calls this with the payer / wallet variables stripped from the environment.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
for skill in kleros-create-dispute kleros-v1-create-dispute kleros-v1-juror; do
  S="$here/../../$skill/scripts"
  npm ci --ignore-scripts --prefix "$S" --no-audit --no-fund
  cd "$S/node_modules/.bin"
  for f in *; do
    [ -L "$f" ] || continue
    t=$(readlink "$f")
    rm "$f"
    if [ "$f" = tsx ] && [ "$skill" != kleros-create-dispute ]; then
      cat > "$f" <<'SHIM'
#!/bin/sh
# eval-sandbox shim written by test/evals/prepare-helper.sh (stock: symlink to ../tsx/dist/cli.mjs)
case "${1:-}" in -*|""|watch) exec node "$(dirname "$0")/../tsx/dist/cli.mjs" "$@" ;; esac
NODE_USE_ENV_PROXY=1 exec node --disable-warning=UNDICI-EHPA --import "$(cd "$(dirname "$0")/.." && pwd)/tsx/dist/loader.mjs" "$@"
SHIM
    else
      printf '#!/bin/sh\n# eval-sandbox shim written by test/evals/prepare-helper.sh\nexec "$(dirname "$0")/%s" "$@"\n' "$t" > "$f"
    fi
    chmod +x "$f"
  done
  echo "prepare-helper: $(ls | wc -l) .bin shims in $S/node_modules/.bin"
done
