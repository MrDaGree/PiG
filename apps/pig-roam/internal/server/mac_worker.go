// SPDX-License-Identifier: MIT

package server

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/harness"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/peer"
)

// Product extension: all paths and the agent executable belong to the desktop.
type macConfig struct {
	Coordinator string
	Key         string
	Projects    map[string]string
	Commands    map[string]string
	Pig         string
}

type macAgent struct {
	macConfig
	root   string
	runner *harness.Runner
}

func loadMacAgent(path string) (*macAgent, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg macConfig
	if err = json.Unmarshal(data, &cfg); err != nil {
		return nil, err
	}
	u, err := url.Parse(cfg.Coordinator)
	if err != nil || !peer.ValidOrigin(u) {
		return nil, errors.New("set coordinator to an HTTPS origin or HTTP loopback")
	}
	if !peer.ValidKey(cfg.Key) {
		return nil, errors.New("pair key must be at least 32 characters")
	}
	for name, dir := range cfg.Projects {
		if !validProjectAlias(name) || !filepath.IsAbs(dir) {
			return nil, fmt.Errorf("invalid project %q", name)
		}
		info, err := os.Stat(dir)
		if err != nil || !info.IsDir() {
			return nil, fmt.Errorf("project %q needs an existing directory", name)
		}
		resolved, err := filepath.EvalSymlinks(dir)
		if err != nil {
			return nil, err
		}
		cfg.Projects[name] = resolved
	}
	if len(cfg.Commands)+len(cfg.Projects) > 128 {
		return nil, errors.New("too many Mac projects and commands")
	}
	for name, path := range cfg.Commands {
		if !validProjectAlias(name) || !filepath.IsAbs(path) {
			return nil, fmt.Errorf("command %q needs an absolute executable path", name)
		}
		if _, err := exec.LookPath(path); err != nil {
			return nil, err
		}
	}
	if cfg.Pig == "" {
		cfg.Pig = "pig"
	}
	cfg.Pig, err = exec.LookPath(cfg.Pig)
	if err != nil {
		return nil, err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return &macAgent{macConfig: cfg, root: filepath.Join(home, ".pig-roam", "paired"), runner: harness.NewRunner()}, nil
}

func (a *macAgent) request(msg macStart) (harness.RunRequest, error) {
	id, err := hex.DecodeString(msg.Session)
	if err != nil || len(id) != 16 {
		return harness.RunRequest{}, errors.New("invalid Mac session")
	}
	dir := filepath.Join(a.root, msg.Session)
	cwd := filepath.Join(dir, "scratch")
	if msg.Project != "" {
		allowed, ok := a.Projects[msg.Project]
		if !ok {
			return harness.RunRequest{}, errors.New("project is not shared")
		}
		resolved, err := filepath.EvalSymlinks(allowed)
		if err != nil || resolved != allowed {
			return harness.RunRequest{}, errors.New("shared folder moved")
		}
		cwd = allowed
	} else if err = os.MkdirAll(cwd, 0700); err != nil {
		return harness.RunRequest{}, err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return harness.RunRequest{}, err
	}
	// Never enter a project by following a replaced chat or scratch directory.
	for _, path := range []string{dir, cwd} {
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() {
			return harness.RunRequest{}, errors.New("Mac workspace unavailable")
		}
	}
	req := harness.RunRequest{
		RunID: msg.ID, HarnessID: "pig", BinaryPath: a.Pig, CWD: cwd,
		SessionPath: filepath.Join(dir, "chat.jsonl"), Prompt: msg.Prompt, Model: msg.Model,
		ThinkingLevel: msg.Thinking, Interactive: msg.Interactive, ToolsOff: msg.Disabled,
	}
	if len(a.Commands) > 0 {
		var commands []string
		for name, path := range a.Commands {
			commands = append(commands, name+": "+strconv.Quote(path))
		}
		slices.Sort(commands)
		req.PromptArgs = []string{"--append-system-prompt", "Local commands on this Mac (use their absolute paths via the shell, check --help before use):\n" + strings.Join(commands, "\n")}
	}
	return req, nil
}

// RunMacWorker reconnects the transport only. An interrupted tool call must never be replayed.
func RunMacWorker(ctx context.Context, path string, log io.Writer) error {
	a, err := loadMacAgent(path)
	if err != nil {
		return err
	}
	client := peer.Client{Origin: a.Coordinator, Key: a.Key, Path: "/api/mac/connect"}
	return client.Run(ctx, log, a.serve)
}

func (a *macAgent) serve(parent context.Context, socket *peer.Socket) error {
	ctx, cancel := context.WithCancel(parent)
	var group sync.WaitGroup
	defer group.Wait()
	defer cancel()
	hello := macHello{Kind: "hello"}
	for name := range a.Projects {
		hello.Projects = append(hello.Projects, name)
	}
	for name := range a.Commands {
		hello.Commands = append(hello.Commands, name)
	}
	if err := socket.Send(hello); err != nil {
		return err
	}
	var mu sync.Mutex
	active := map[string]context.CancelFunc{}
	sessions := map[string]bool{}
	return socket.Listen(peer.Routes{
		"stop": peer.Decode(func(msg peer.Header) error {
			mu.Lock()
			if stop := active[msg.ID]; stop != nil {
				stop()
			}
			mu.Unlock()
			return nil
		}),
		"reply": peer.Decode(func(msg macReply) error {
			if msg.Reply != nil {
				if err := a.runner.Respond(msg.ID, msg.Reply.ID, *msg.Reply); err != nil {
					return socket.Send(macEvent{Header: peer.Header{ID: msg.ID}, Event: &harness.StreamEvent{Type: "notice", Text: err.Error()}})
				}
			}
			return nil
		}),
		"start": peer.Decode(func(msg macStart) error {
			mu.Lock()
			if active[msg.ID] != nil || sessions[msg.Session] {
				mu.Unlock()
				return socket.Send(macEvent{Header: peer.Header{ID: msg.ID}, Event: &harness.StreamEvent{Type: "done", Error: "Mac session busy"}})
			}
			runCtx, stop := context.WithCancel(ctx)
			active[msg.ID] = stop
			sessions[msg.Session] = true
			mu.Unlock()
			group.Add(1)
			go func() {
				defer group.Done()
				defer stop()
				var done *harness.StreamEvent
				emit := func(ev harness.StreamEvent) {
					if ev.Type == "done" {
						done = &ev
						return
					}
					_ = socket.Send(macEvent{Header: peer.Header{ID: msg.ID}, Event: &ev})
				}
				req, err := a.request(msg)
				if err == nil {
					err = a.runner.Run(runCtx, req, emit)
				}
				if done == nil {
					done = &harness.StreamEvent{Type: "done"}
					if err != nil {
						done.Error = err.Error()
						emit(harness.StreamEvent{Type: "error", Error: done.Error})
					}
				}
				mu.Lock()
				delete(active, msg.ID)
				delete(sessions, msg.Session)
				mu.Unlock()
				_ = socket.Send(macEvent{Header: peer.Header{ID: msg.ID}, Event: done})
			}()
			return nil
		}),
	})
}
