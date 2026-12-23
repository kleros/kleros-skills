#!/bin/sh
# Operator setup for the behaviour evals (run outside the eval, with network).
# Installs the four helpers (kleros-create-dispute, kleros-v1-create-dispute,
# kleros-v1-juror, kleros-v1-governor, kleros-foresight) from their lockfiles exactly as SKILL.md does (`npm ci --ignore-scripts`),
# then adapts ONLY the gitignored node_modules/.bin entries to the `claude plugin eval` Linux
# sandbox (see test/evals/README.md "Sandbox adaptations"):
#   The eval masks every resolvable symlink inside the plugin tree (deny read+write), and
#   bubblewrap applies the deny to the symlink's TARGET — so .bin/tsx -> tsx/dist/cli.mjs
#   would make cli.mjs itself unreadable. Fix: replace each .bin symlink with a plain-file
#   shell shim. Every SKILL.md launch (`node --import <scripts>/node_modules/tsx/dist/loader.mjs`,
#   with NODE_USE_ENV_PROXY=1 inline) needs nothing else: no tsx IPC socket, and Node's
#   fetch uses the sandbox proxy.
# A real `npm ci` restores the stock symlinks. Re-run this after any reinstall.
# run.sh calls this with the payer / wallet variables stripped from the environment.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
for skill in kleros-create-dispute kleros-v1-create-dispute kleros-v1-juror kleros-v1-governor kleros-foresight; do
  S="$here/../../$skill/scripts"
  npm ci --ignore-scripts --prefix "$S" --no-audit --no-fund
  cd "$S/node_modules/.bin"
  for f in *; do
    [ -L "$f" ] || continue
    t=$(readlink "$f")
    rm "$f"
    printf '#!/bin/sh\n# eval-sandbox shim written by test/evals/prepare-helper.sh\nexec "$(dirname "$0")/%s" "$@"\n' "$t" > "$f"
    chmod +x "$f"
  done
  echo "prepare-helper: $(ls | wc -l) .bin shims in $S/node_modules/.bin"
done
