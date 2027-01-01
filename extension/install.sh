#!/usr/bin/env bash
# Builds the extension from this clone and installs it in VS Code.
# Run it in VS Code's own terminal, so that it goes to the right place when you use WSL.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
version=0.1.$(date +%s) # a new one each time, to see below whether this build was installed

# VS Code runs a copy of this folder, which has to find the scripts of the clone.
python3 - "$(dirname -- "$here")" >"$here/home.json" <<'PYTHON'
import json, sys
print(json.dumps({"folder": sys.argv[1]}))
PYTHON

(cd "$here" && npx --yes @vscode/vsce@3 package "$version" --no-update-package-json --no-git-tag-version \
    --skip-license --allow-missing-repository --out agent-hub.vsix)

# Without a connection to VS Code, the code command does nothing and can still report success.
code --install-extension "$here/agent-hub.vsix" --force || true
if ! code --list-extensions --show-versions 2>/dev/null | grep -qxF "wh-dev-tools.agent-hub@$version"; then
    echo >&2
    echo 'NOT INSTALLED: this terminal has no connection to VS Code. A terminal loses it when the window' >&2
    echo 'is reloaded. Open a new terminal in VS Code (Terminal > New Terminal) and run this again.' >&2
    exit 1
fi
echo
echo "Installed version $version. Now run \"Developer: Reload Window\" in VS Code, then click the Agent Hub icon in the left bar."
