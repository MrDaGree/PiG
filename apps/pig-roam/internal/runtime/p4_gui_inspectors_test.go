// SPDX-License-Identifier: MIT

package runtime

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInspectorsUpgradeExistingProfile(t *testing.T) {
	root := t.TempDir()
	if err := seedBuiltinPluginIfEmpty(root); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, DefaultPluginDir, "web.ts")
	const custom = "// existing profile with desktop edits"
	if err := os.WriteFile(old, []byte(custom), 0600); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := seedBuiltinPluginIfEmpty(root); err != nil {
			t.Fatal(err)
		}
		if err := SeedP4GUIPlugins(root); err != nil {
			t.Fatal(err)
		}
		saved, err := os.ReadFile(old)
		if err != nil || string(saved) != custom {
			t.Fatalf("starter plugin overwritten: %v", err)
		}
		inspector := filepath.Join(root, "gui-inspectors", "web.ts")
		data, err := os.ReadFile(inspector)
		if err != nil {
			t.Fatal(err)
		}
		transcript, err := os.ReadFile(filepath.Join(root, "gui-transcript", "figures.ts"))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(transcript), "conversationSection") {
			t.Fatal("missing context popover")
		}
		if strings.Count(string(data), "pig-roam.mac.inspector") != 1 || strings.Contains(string(data), "pig-roam.context.inspector") {
			t.Fatal("the Mac view belongs in the inspector, context belongs in the composer")
		}
		if i == 0 {
			if err := os.WriteFile(inspector, []byte("// previous release"), 0644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestInspectorsBuild(t *testing.T) {
	VerifyP4GUIPluginCSPAndBuild(t, "gui-inspectors")
}
