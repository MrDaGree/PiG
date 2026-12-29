#!/bin/sh
# Roam runs print turns in fresh processes. Keep the bundled extensions outside
# the persistent home so rebuilding updates them even on existing volumes.
set -eu
root=/opt/roam-plugins
# Automated turns receive their complete grant from the coordinator.
if [ "${PIG_ROAM_AUTOMATED_TURN:-}" = "1" ]; then
    exec "$root/pig" "$@"
fi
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
