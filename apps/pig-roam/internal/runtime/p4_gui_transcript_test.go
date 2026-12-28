package runtime

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP4TranscriptGUICSPEmbedAndBuild(t *testing.T) {
	VerifyP4GUIPluginCSPAndBuild(t, "gui-transcript")
}

func TestP4TranscriptGUIFilesPresent(t *testing.T) {
	var spec *P4GUIPluginSpec
	for _, s := range P4GUIPlugins() {
		if s.ID == "gui-transcript" {
			cp := s
			spec = &cp
			break
		}
	}
	if spec == nil {
		t.Fatal("gui-transcript plugin not registered")
	}
	if strings.TrimSpace(spec.CSS) == "" {
		t.Fatal("expected non-empty styles.css")
	}
	required := []string{
		"answer-chips.ts",
		"answer-markdown.ts",
		"attach-drop.ts",
		"attachers.ts",
		"call-words.ts",
		"composer-buttons.ts",
		"detail-picker.ts",
		"figures.ts",
		"marker-sheet.ts",
		"rows/marker-row.ts",
		"rows/nested-row.ts",
		"rows/results-row.ts",
		"rows/row-view.ts",
		"rows/step-row.ts",
		"rows/thought-row.ts",
		"script-detail.ts",
		"send-menu.ts",
		"session-composer.ts",
		"session-view.ts",
		"stand-ins/timeline.ts",
		"steps-view.ts",
		"upload-notices.ts",
		"written-in.ts",
	}
	for _, rel := range required {
		if _, ok := spec.Files[rel]; !ok {
			t.Errorf("missing embedded file %s", rel)
		}
	}
}

func TestTranscriptUpgradeExistingProfile(t *testing.T) {
	root := t.TempDir()
	if err := seedBuiltinPluginIfEmpty(root); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, DefaultPluginDir, "web.ts")
	const custom = "// existing profile with desktop edits"
	if err := os.WriteFile(old, []byte(custom), 0600); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(root, "gui-inspectors")
	if err := os.MkdirAll(legacy, 0755); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(legacy, "web.ts")
	if err := os.WriteFile(entry, []byte("pig-roam.mac.inspector"), 0644); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := seedBuiltinPluginIfEmpty(root); err != nil {
			t.Fatal(err)
		}
		if err := SeedP4GUIPlugins(root); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(entry); !os.IsNotExist(err) {
			t.Fatalf("retired view still loadable: %v", err)
		}
		saved, err := os.ReadFile(old)
		if err != nil || string(saved) != custom {
			t.Fatalf("starter plugin overwritten: %v", err)
		}
		transcript, err := os.ReadFile(filepath.Join(root, "gui-transcript", "conversation-figures.ts"))
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(transcript), "contextUsage") {
			t.Fatal("missing context popover")
		}
		if i == 0 {
			if err := os.WriteFile(filepath.Join(root, "gui-transcript", "conversation-figures.ts"), []byte("// previous release"), 0644); err != nil {
				t.Fatal(err)
			}
		}
	}
}
