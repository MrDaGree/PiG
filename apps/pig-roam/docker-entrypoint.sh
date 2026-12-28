#!/bin/sh
# Installs the skills and extensions named by PIG_ROAM_SKILLS and PIG_ROAM_EXTENSIONS into the container home.
set -eu
set -f

skills="${PIG_ROAM_SKILLS:-}"
extensions="${PIG_ROAM_EXTENSIONS:-}"

config_dir="$HOME/.pig-roam/default"
mkdir -p "$config_dir"
node - "$config_dir/pi.json" <<'EOF'
const fs = require("fs");
const path = process.argv[2];
let config = {};
try {
	config = JSON.parse(fs.readFileSync(path, "utf8"));
} catch {}
if (config === null || typeof config !== "object" || Array.isArray(config)) config = {};
config.allowUserCliExtensions = true;
fs.writeFileSync(path, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
EOF

if [ -n "$skills" ] || [ -n "$extensions" ]; then
	stamp="$HOME/.pig-roam/installed-resources"
	want="skills=$skills
extensions=$extensions"
	if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$want" ]; then
		status=0
		for spec in $(printf '%s' "$skills" | tr ',' ' '); do
			echo "pig-roam: installing skill $spec"
			npx -y skills@1.5.25 add -g -y -a universal --no-telemetry "$spec" || status=1
		done
		for spec in $(printf '%s' "$extensions" | tr ',' ' '); do
			echo "pig-roam: installing extension $spec"
			pig install "$spec" || status=1
		done
		if [ "$status" -eq 0 ]; then
			mkdir -p "$(dirname "$stamp")"
			printf '%s' "$want" >"$stamp"
		fi
	fi
fi

exec pig-roam "$@"
