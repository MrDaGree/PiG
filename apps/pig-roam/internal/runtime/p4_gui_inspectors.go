// SPDX-License-Identifier: MIT

package runtime

import _ "embed"

// Product extension: seed inspectors alongside the other managed GUI plugins.
// The first-run core is user-editable and therefore never refreshed on upgrades.
//
//go:embed p4gui/inspectors/web.ts
var inspectorsWebTS string

func init() {
	RegisterP4GUIPlugin(P4GUIPluginSpec{
		ID:          "gui-inspectors",
		PackageName: "@pig-roam/gui-inspectors",
		Description: "Paired Mac chats",
		EntryTS:     inspectorsWebTS,
	})
}
