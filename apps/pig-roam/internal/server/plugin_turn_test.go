// SPDX-License-Identifier: MIT
package server

import (
	"context"
	"os"
	"path/filepath"
	goruntime "runtime"
	"testing"
	"time"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/runtime"
)

func TestInstalledScheduleAndMemory(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("test harness uses a POSIX shell")
	}
	// Local server.sock has the platform's Unix socket path length bound.
	dir, err := os.MkdirTemp("/tmp", "roam-plugins-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	c := startTurns(t, func(opts *runtime.Options) {
		opts.DisableChord = false
		opts.DataDir = dir
		for _, name := range []string{"memory", "scheduling", "webhooks"} {
			src := filepath.Join("..", "..", "plugins", name)
			dst := filepath.Join(dir, "plugins", name)
			if err := os.MkdirAll(dst, 0700); err != nil {
				t.Fatal(err)
			}
			files, err := os.ReadDir(src)
			if err != nil {
				t.Fatal(err)
			}
			for _, f := range files {
				b, err := os.ReadFile(filepath.Join(src, f.Name()))
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dst, f.Name()), b, 0600); err != nil {
					t.Fatal(err)
				}
			}
		}
		t.Setenv("PIG_ROAM_WEBHOOK_PORT", "0")
	})
	if !c.rt.Status().ChordActive {
		t.Fatalf("plugin host: %+v", c.rt.Status().ChordError)
	}
	action := func(plugin string, req any) map[string]any {
		t.Helper()
		var result map[string]any
		c.call("POST", "/api/plugin-actions/"+plugin, req, 200, &result)
		return result
	}
	action("memory", map[string]any{"action": "edit", "workspace": "project", "target": "user", "revision": 0, "operations": []any{map[string]string{"action": "add", "content": "metric"}}})
	action("scheduling", map[string]any{"action": "save", "id": "daily", "workspace": c.srv.currentCWD(), "trigger": "heartbeat", "minutes": 60, "prompt": "brief", "destination": "reuse"})
	var conv string
	for range 2 {
		run := action("scheduling", map[string]any{"action": "run", "id": "daily"})
		end := time.Now().Add(20 * time.Second)
		for {
			history := action("scheduling", map[string]string{"action": "list"})["runs"].([]any)
			item := history[0].(map[string]any)
			if item["id"] != run["id"] {
				t.Fatal(item)
			}
			if item["status"] == "succeeded" {
				id := item["conversation"].(string)
				if conv != "" && conv != id {
					t.Fatalf("split session: %s and %s", conv, id)
				}
				conv = id
				break
			}
			if time.Now().After(end) || item["status"] == "failed" {
				t.Fatalf("run: %+v", item)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	entries, err := c.rt.DurableConversationEntries(context.Background(), conv, 20)
	if err != nil || len(entries) != 4 {
		t.Fatalf("history: %+v %v", entries, err)
	}
	action("webhooks", map[string]string{"action": "list"})
}

func TestPrivateMarkerSurvivesForkBeforeMarkerAndProjectSharing(t *testing.T) {
	s := newSharing(t)
	ctx := t.Context()
	entry, err := s.rt.AppendDurableMessage(ctx, s.inShared, "user", "Original public turn")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.rt.KeepConversationPrivate(ctx, s.inShared); err != nil {
		t.Fatal(err)
	}
	fork, err := s.rt.ForkDurableConversation(ctx, s.inShared, entry.ID)
	if err != nil {
		t.Fatal(err)
	}
	guest, _ := s.invited(s.shared.ID, "guest", "Guest")
	for _, id := range []string{s.inShared, fork.ID} {
		if status, _ := s.ask("GET", entriesOf(id), guest, ""); status != 404 {
			t.Fatalf("guest read private conversation %s: %d", id, status)
		}
	}
	s.reads(guest, []string{s.shared.ID}, nil)
	if status, _ := s.ask("POST", "/api/plugin-actions/memory", guest, `{"action":"list"}`); status != 403 {
		t.Fatalf("guest accessed owner controls: %d", status)
	}
}
