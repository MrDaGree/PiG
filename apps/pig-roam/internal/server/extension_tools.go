package server

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/runtime"
)

func (s *Server) turnEnv(model string) []string {
	env := s.agentKeys(model)
	if s.cfg.Runtime != nil && s.cfg.Runtime.DataDir() != "" {
		env = append(env, "PIG_ROAM_TOOL_INVENTORY="+filepath.Join(s.cfg.Runtime.DataDir(), "extension-tools.json"))
	}
	return env
}

// Names enter --exclude-tools as comma-separated patterns. Only literal tool
// names may be selected, and the fixed controls own their own names.
var extensionName = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

func validExtensionName(name string) bool {
	switch name {
	case "read", "write", "edit", "bash", "mcp", "codemode", "tool_search", "grep", "find", "ls", "powershell":
		return false
	}
	return extensionName.MatchString(name) && !strings.HasPrefix(name, "mcp__")
}

func (s *Server) extensionTools(policy runtime.ToolsPolicy) []runtime.ExtensionTool {
	var reported []runtime.ExtensionTool
	if file, err := os.Open(filepath.Join(s.cfg.Runtime.DataDir(), "extension-tools.json")); err == nil {
		defer file.Close()
		if json.NewDecoder(io.LimitReader(file, 2<<20)).Decode(&reported) != nil {
			reported = nil
		}
	}
	// Excluded registrations disappear from getAllTools. Keep their last
	// descriptions until the owner turns them back on.
	byName := make(map[string]runtime.ExtensionTool)
	for _, tool := range reported {
		if validExtensionName(tool.Name) {
			tool.Enabled = true
			byName[tool.Name] = tool
		}
	}
	for name, tool := range policy.DisabledExtensions {
		if validExtensionName(name) {
			tool.Name = name
			tool.Enabled = false
			byName[name] = tool
		}
	}
	tools := make([]runtime.ExtensionTool, 0, len(byName))
	for _, tool := range byName {
		tools = append(tools, tool)
	}
	slices.SortFunc(tools, func(a, b runtime.ExtensionTool) int {
		if a.Source != b.Source {
			return strings.Compare(a.Source, b.Source)
		}
		return strings.Compare(a.Name, b.Name)
	})
	return tools
}
