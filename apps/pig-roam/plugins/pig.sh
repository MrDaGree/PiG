#!/bin/sh
# Roam runs print turns in fresh processes. Keep the bundled extensions outside
# the persistent home so rebuilding updates them even on existing volumes.
set -eu
root=/opt/roam-plugins
for arg do
    case "$arg" in
        --) break ;;
        -p|--print)
            exec "$root/pig" --tools +codemode,+tool_search --extension "$root/tool-inventory.mjs" \
                --extension "$root/pi-ast-grep/index.ts" \
                --extension "$root/ponytail/pi-extension/index.js" \
                --skill "$root/ponytail/skills" "$@"
            ;;
    esac
done
exec "$root/pig" "$@"
