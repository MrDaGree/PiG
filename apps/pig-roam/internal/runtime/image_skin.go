package runtime

import (
	"os"
	"path/filepath"
)

// The image owns this built-in directory. User plugins live in a separate
// volume directory and survive image changes.
func seedImageSkin(root, userPlugins string) error {
	source := os.Getenv("PIG_ROAM_SKIN_DIR")
	if source == "" {
		return nil
	}
	target := filepath.Join(root, "roam-image-skin")
	entries, err := os.ReadDir(source)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(target); err != nil || len(entries) == 0 {
		return err
	}
	// An existing installation owns its assets and must register only once.
	name := readPluginPackageName(source, "")
	if name != "" {
		plugins, err := os.ReadDir(userPlugins)
		if err != nil {
			return err
		}
		for _, plugin := range plugins {
			if plugin.IsDir() && readPluginPackageName(filepath.Join(userPlugins, plugin.Name()), "") == name {
				return nil
			}
		}
	}
	return os.CopyFS(target, os.DirFS(source))
}
