#!/usr/bin/env bash
# Builds Agent Hub from this clone, and makes the command `agent-hub` for it.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
bin="$HOME/.local/bin"

if ! node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 18) ? 0 : 1)'; then
    echo 'Agent Hub needs Node.js 22.18 or newer.' >&2
    exit 1
fi

(cd "$here" && npm ci --ignore-scripts --no-audit --no-fund && npm run build)

mkdir -p "$bin"
if [[ -e "$bin/agent-hub" && ! -L "$bin/agent-hub" ]]; then
    echo "$bin/agent-hub is there already, and is not a link of Agent Hub. Move it away first." >&2
    exit 1
fi
ln -sfn "$here/agent-hub" "$bin/agent-hub"

echo
if [[ ":$PATH:" == *":$bin:"* ]]; then
    echo 'Done. Type agent-hub to open it. If it was open already, type agent-hub restart.'
else
    echo "Done. Type $bin/agent-hub to open it, or put $bin in your PATH."
fi
