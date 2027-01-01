#!/usr/bin/env bash
# Builds the extension from this clone and installs it in VS Code.
# Run it in VS Code's own terminal, so that it goes to the right place when you use WSL.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

if ! command -v code >/dev/null; then
    echo "The code command is missing. Run this in VS Code's own terminal." >&2
    exit 1
fi

# VS Code runs a copy of this folder, which has to find the scripts of the clone.
python3 - "$(dirname -- "$here")" >"$here/home.json" <<'PYTHON'
import json, sys
print(json.dumps({"folder": sys.argv[1]}))
PYTHON

(cd "$here" && npx --yes @vscode/vsce@3 package --skip-license --allow-missing-repository --out agent-hub.vsix)
code --install-extension "$here/agent-hub.vsix" --force
echo
echo 'Now run "Developer: Reload Window" in VS Code, then click the Agent Hub icon in the left bar.'
