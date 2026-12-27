package runtime

import (
	"os"
	"path/filepath"
	"testing"
)

func TestImageSkinReplacement(t *testing.T) {
	root := t.TempDir()
	source := t.TempDir()
	user := t.TempDir()
	t.Setenv("PIG_ROAM_SKIN_DIR", source)
	if err := os.WriteFile(filepath.Join(source, "web.ts"), []byte("skin"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := seedImageSkin(root, user); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "roam-image-skin", "web.ts")
	if data, err := os.ReadFile(path); err != nil || string(data) != "skin" {
		t.Fatalf("installed skin %q, %v", data, err)
	}
	if err := os.WriteFile(filepath.Join(source, "package.json"), []byte(`{"name":"@pig-roam/skin-hermes"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.CopyFS(filepath.Join(user, "custom-name"), os.DirFS(source)); err != nil {
		t.Fatal(err)
	}
	if err := seedImageSkin(root, user); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("duplicate skin: %v", err)
	}
	t.Setenv("PIG_ROAM_SKIN_DIR", t.TempDir())
	if err := seedImageSkin(root, user); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("stale skin: %v", err)
	}
}
