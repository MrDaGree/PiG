// SPDX-License-Identifier: MIT

package runtime

import (
	"context"
	"testing"
)

func TestPairedChatRetainsItsDestination(t *testing.T) {
	rt := startForBackup(t)
	ctx := context.Background()
	for _, project := range []string{"", "cad"} {
		dest := PairedDestination{Machine: "mac", Project: project, Session: "unique"}
		chat, err := rt.CreatePairedChat(ctx, "Study", t.TempDir(), dest)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = rt.RenameDurableConversation(ctx, chat.ID, "Study 2"); err != nil {
			t.Fatal(err)
		}
		got, err := rt.PairedChat(ctx, chat.ID)
		if err != nil || got != dest {
			t.Fatalf("destination %+v, %v", got, err)
		}
	}
}
