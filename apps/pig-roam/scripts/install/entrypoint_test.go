//go:build !windows

package install

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestDockerEntrypointInstallsSpecsOncePerChange(t *testing.T) {
	dir := t.TempDir()
	home := filepath.Join(dir, "home")
	tools := filepath.Join(dir, "tools")
	calls := filepath.Join(dir, "calls")
	for _, d := range []string{home, tools} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	stub := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(tools, name), []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	stub("npx", `printf 'npx %s\n' "$*" >> "$CALLS"`)
	stub("pig", `printf 'pig %s\n' "$*" >> "$CALLS"`)
	stub("pig-roam", `printf 'run %s\n' "$*" >> "$CALLS"`)
	script, err := filepath.Abs(filepath.Join("..", "..", "docker-entrypoint.sh"))
	if err != nil {
		t.Fatal(err)
	}
	run := func(skills, extensions string) {
		t.Helper()
		cmd := exec.Command("/bin/sh", script, "server")
		cmd.Dir = dir
		env := []string{}
		for _, kv := range os.Environ() {
			if !strings.HasPrefix(kv, "PIG_ROAM_") && !strings.HasPrefix(kv, "HOME=") && !strings.HasPrefix(kv, "PATH=") && !strings.HasPrefix(kv, "CALLS=") {
				env = append(env, kv)
			}
		}
		cmd.Env = append(env, "HOME="+home, "PATH="+tools+":"+os.Getenv("PATH"), "CALLS="+calls,
			"PIG_ROAM_SKILLS="+skills, "PIG_ROAM_EXTENSIONS="+extensions)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("entrypoint failed: %v\n%s", err, out)
		}
	}
	logText := func() string {
		t.Helper()
		raw, err := os.ReadFile(calls)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}

	configPath := filepath.Join(home, ".pig-roam", "default", "pi.json")
	if err := os.MkdirAll(filepath.Dir(configPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(configPath, []byte(`{"port":8799}`), 0o600); err != nil {
		t.Fatal(err)
	}

	run("danyuchn/asd-ste100-skill,obra/superpowers", "git:github.com/DietrichGebert/ponytail")
	var config map[string]any
	raw, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatal(err)
	}
	if config["allowUserCliExtensions"] != true || config["port"] != float64(8799) {
		t.Fatalf("pi.json = %s", raw)
	}
	want := strings.Join([]string{
		"npx -y skills@1.5.25 add -g -y -a universal --no-telemetry danyuchn/asd-ste100-skill",
		"npx -y skills@1.5.25 add -g -y -a universal --no-telemetry obra/superpowers",
		"pig install git:github.com/DietrichGebert/ponytail",
		"run server",
		"",
	}, "\n")
	if got := logText(); got != want {
		t.Fatalf("first run calls:\n%s\nwant:\n%s", got, want)
	}

	run("danyuchn/asd-ste100-skill,obra/superpowers", "git:github.com/DietrichGebert/ponytail")
	if got := logText(); got != want+"run server\n" {
		t.Fatalf("unchanged run installed again:\n%s", got)
	}

	run("obra/superpowers", "git:github.com/DietrichGebert/ponytail")
	if got := logText(); strings.Count(got, "npx ") != 3 || !strings.HasSuffix(got, "run server\n") {
		t.Fatalf("changed run did not reinstall specs:\n%s", got)
	}
}
