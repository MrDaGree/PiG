// SPDX-License-Identifier: MIT

package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"
	"time"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/harness"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/peer"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/peer/peertest"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/runtime"
)

func TestMacWorkerAdHocAndSharedProject(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	allowed := filepath.Join(root, "design")
	if err = os.Mkdir(allowed, 0700); err != nil {
		t.Fatal(err)
	}
	agent := macAgent{macConfig: macConfig{Projects: map[string]string{"design": allowed}}, root: filepath.Join(root, "work")}
	msg := macStart{Session: strings.Repeat("a", 32), Prompt: "create a part"}
	first, err := agent.request(msg)
	if err != nil {
		t.Fatal(err)
	}
	if first.CWD == allowed || !strings.HasPrefix(first.CWD, agent.root+string(os.PathSeparator)) {
		t.Fatal(first.CWD)
	}
	if err = os.WriteFile(filepath.Join(first.CWD, "part"), []byte("draft"), 0600); err != nil {
		t.Fatal(err)
	}
	resumed, err := agent.request(msg)
	if err != nil || first.SessionPath != resumed.SessionPath || resumed.CWD != first.CWD {
		t.Fatalf("lost scratch chat: %v", err)
	}
	msg.Session = strings.Repeat("b", 32)
	other, err := agent.request(msg)
	if err != nil || other.CWD == first.CWD || other.SessionPath == first.SessionPath {
		t.Fatal("scratch conversations shared files")
	}
	msg.Project = "design"
	msg.Session = strings.Repeat("c", 32)
	project, err := agent.request(msg)
	if err != nil || project.CWD != allowed {
		t.Fatalf("project: %v %s", err, project.CWD)
	}
	for _, name := range []string{"../design", allowed, "unknown"} {
		msg.Project = name
		if _, err := agent.request(msg); err == nil {
			t.Fatalf("accepted %s", name)
		}
	}
	msg.Project = ""
	msg.Session = "../../escape"
	if _, err := agent.request(msg); err == nil {
		t.Fatal("accepted invalid session")
	}
}

func TestMacPairIsDisabledByDefaultAndRejectsUnpairedConnections(t *testing.T) {
	srv, err := New(Config{Host: "127.0.0.1", CWD: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"", strings.Repeat("x", 32)} {
		srv.cfg.PairKey = key
		req := newLoopbackRequest(http.MethodGet, "/api/mac/connect", nil)
		req.Header.Set("Authorization", "Bearer "+strings.Repeat("y", 32))
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		if rec.Code != 403 {
			t.Fatalf("unauthorized worker: %d", rec.Code)
		}
	}
	if _, err := srv.newMacDestination(""); err == nil {
		t.Fatal("created a Mac chat offline")
	}
}

func TestMacPairDisallowsSilentFallback(t *testing.T) {
	srv := &Server{cfg: Config{PairKey: strings.Repeat("x", 32)}}
	srv.mac.socket = &peer.Socket{}
	srv.mac.projects = []string{"parts"}
	dest, err := srv.newMacDestination("")
	if err != nil || dest.Project != "" {
		t.Fatalf("no project: %v", err)
	}
	if _, err = srv.newMacDestination("parts"); err != nil {
		t.Fatal(err)
	}
	if _, err = srv.newMacDestination("other"); err == nil {
		t.Fatal("unadvertised project accepted")
	}
	srv.cfg.PairKey = strings.Repeat("z", 32)
	if srv.macOnline(dest) {
		t.Fatal("another machine took the chat")
	}
	srv.mac.socket = nil
	if err = srv.runOnMac(context.Background(), &chatRun{turn: chatTurn{mac: runtime.PairedDestination{Machine: "unavailable"}}}, nil); err == nil {
		t.Fatal("offline turn succeeded")
	}
}

func TestMacWorkerStreamsAnAdHocTurnThroughTheCoordinator(t *testing.T) {
	if goruntime.GOOS == "windows" {
		t.Skip("the Mac worker fixture uses a POSIX executable")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	key := strings.Repeat("a", 64)
	rt, err := runtime.Start(ctx, runtime.Options{Name: "paired", IsolatedRoot: t.TempDir(), CWD: t.TempDir(), DisableChord: true})
	if err != nil {
		t.Fatal(err)
	}
	defer rt.Close(context.Background())
	srv, err := New(Config{Host: "127.0.0.1", PairKey: key, CWD: t.TempDir(), Runtime: rt})
	if err != nil {
		t.Fatal(err)
	}
	dialer := peertest.Dialer(srv.Handler())
	worker := peer.Client{Origin: "http://127.0.0.1", Path: "/api/mac/connect", Key: key, Dialer: dialer}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pig := filepath.Join(root, "pig")
	if err = os.WriteFile(pig, []byte(`#!/bin/sh
case "$*" in
  *--append-system-prompt*modeler*) ;;
  *) exit 5 ;;
esac
printf '{"type":"text_delta","delta":"%s"}\n' "$PWD"
`), 0700); err != nil {
		t.Fatal(err)
	}
	agent := macAgent{macConfig: macConfig{Commands: map[string]string{"modeler": pig}, Pig: pig, Projects: map[string]string{"design": root}}, root: filepath.Join(root, "work"), runner: harness.NewRunner()}
	workerDone := make(chan error, 1)
	go func() { workerDone <- worker.Run(ctx, io.Discard, agent.serve) }()
	for !srv.macOnline(runtime.PairedDestination{Machine: srv.macID()}) {
		select {
		case err := <-workerDone:
			t.Fatal(err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		default:
			goruntime.Gosched()
		}
	}
	inventory := httptest.NewRecorder()
	srv.Handler().ServeHTTP(inventory, newLoopbackRequest("GET", "/api/mac/projects", nil))
	if !strings.Contains(inventory.Body.String(), "modeler") || strings.Contains(inventory.Body.String(), root) {
		t.Fatalf("desktop aliases: %s", inventory.Body.String())
	}
	var lastID string
	for _, project := range []string{"", "design"} {
		create := httptest.NewRecorder()
		srv.Handler().ServeHTTP(create, newLoopbackRequest(http.MethodPost, "/api/durable/conversations", strings.NewReader(`{"mac":{"project":"`+project+`"}}`)))
		var saved struct {
			Conversation runtime.DurableConversationSummary
		}
		if create.Code != 201 || json.Unmarshal(create.Body.Bytes(), &saved) != nil || saved.Conversation.MacTarget == "" {
			t.Fatalf("create: %d %s", create.Code, create.Body.String())
		}
		lastID = saved.Conversation.ID
		dest, err := rt.PairedChat(ctx, saved.Conversation.ID)
		if err != nil {
			t.Fatal(err)
		}
		stream := httptest.NewRecorder()
		srv.Handler().ServeHTTP(stream, newLoopbackRequest(http.MethodPost, "/api/chat/stream", strings.NewReader(`{"prompt":"where","durableConversationId":"`+saved.Conversation.ID+`"}`)))
		text := stream.Body.String()
		want := root
		if project == "" {
			want = filepath.Join(agent.root, dest.Session, "scratch")
		}
		if stream.Code != 200 || !strings.Contains(text, want) || !strings.Contains(text, "event: done") {
			t.Fatalf("got %q, want %q: %v", text, want, err)
		}
		entries, err := rt.DurableConversationEntries(ctx, lastID, 20)
		if err != nil || len(entries) < 2 || entries[len(entries)-1].Text != want {
			t.Fatalf("saved answer: %+v, %v", entries, err)
		}
		if _, err := rt.ForkDurableConversation(ctx, lastID, entries[0].ID); err == nil {
			t.Fatal("branched into a shared worker session")
		}

	}
	cancel()
	<-workerDone
	offline := httptest.NewRecorder()
	srv.Handler().ServeHTTP(offline, newLoopbackRequest(http.MethodPost, "/api/chat/stream", strings.NewReader(`{"prompt":"offline","durableConversationId":"`+lastID+`"}`)))
	if offline.Code != http.StatusConflict || !strings.Contains(offline.Body.String(), "Mac offline") {
		t.Fatalf("offline routing: %d %s", offline.Code, offline.Body.String())
	}
}
