// SPDX-License-Identifier: MIT

package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/harness"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/peer"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/runtime"
)

// Product extension: an owner can pair a single outbound desktop worker.
// The worker resolves aliases, local paths and the agent executable on the desktop.
type macHello struct {
	Kind     string
	Projects []string
	Commands []string
}

type macStart struct {
	peer.Header
	Project     string
	Session     string
	Prompt      string
	Model       string
	Thinking    string
	Disabled    []string
	Interactive bool
}

type macEvent struct {
	peer.Header
	Event *harness.StreamEvent
}

type macReply struct {
	peer.Header
	Reply *harness.InteractiveResponse
}

type pairedMac struct {
	mu       sync.Mutex
	socket   *peer.Socket
	projects []string
	commands []string
	jobs     map[string]chan harness.StreamEvent
	pending  map[string]map[string]harness.PendingRequest
}

func (s *Server) handleMacConnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "GET required", 405)
		return
	}
	ctx, cancel := s.untilShutdown(r)
	defer cancel()
	_ = peer.Accept(ctx, w, r, s.cfg.PairKey, s.serveMac)
}

func (s *Server) serveMac(_ context.Context, socket *peer.Socket) error {
	var hello macHello
	if err := socket.Read(&hello); err != nil {
		return err
	}
	if hello.Kind != "hello" || len(hello.Projects)+len(hello.Commands) > 128 {
		return errors.New("invalid Mac greeting")
	}
	for _, name := range slices.Concat(hello.Projects, hello.Commands) {
		if !validProjectAlias(name) {
			return errors.New("invalid Mac alias")
		}
	}
	m := &s.mac
	m.mu.Lock()
	if m.socket != nil {
		m.mu.Unlock()
		return errors.New("Mac already connected")
	}
	m.socket = socket
	slices.Sort(hello.Projects)
	m.projects = hello.Projects
	slices.Sort(hello.Commands)
	m.commands = hello.Commands
	m.jobs = make(map[string]chan harness.StreamEvent)
	m.pending = make(map[string]map[string]harness.PendingRequest)
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, events := range m.jobs {
			close(events)
		}
		m.socket = nil
		m.pending = nil
		m.jobs = nil
		m.projects = nil
		m.commands = nil
	}()
	// Mac stream events originally carry ID and Event without a Kind.
	return socket.Listen(peer.Routes{
		"": peer.Decode(m.receive),
	})
}

func (m *pairedMac) receive(msg macEvent) error {
	m.mu.Lock()
	events := m.jobs[msg.ID]
	m.mu.Unlock()
	if events == nil || msg.Event == nil {
		return nil
	}
	msg.Event.RunID = msg.ID
	msg.Event.Harness = "pig"
	if msg.Event.Type == "interactive_request" && msg.Event.Request != nil {
		msg.Event.Request.RunID = msg.ID
		m.mu.Lock()
		if pending := m.pending[msg.ID]; pending != nil {
			pending[msg.Event.Request.ID] = *msg.Event.Request
		}
		m.mu.Unlock()
	}
	if msg.Event.Type == "interactive_resolved" {
		m.mu.Lock()
		delete(m.pending[msg.ID], msg.Event.RequestID)
		m.mu.Unlock()
	}
	select {
	case events <- *msg.Event:
		return nil
	default:
		return errors.New("Mac event buffer full")
	}
}

func validProjectAlias(name string) bool {
	return len(name) > 0 && len(name) <= 80 && !strings.ContainsAny(name, "/\\\r\n\x00") && strings.TrimSpace(name) == name
}

func (s *Server) handleMacProjects(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "GET required", 405)
		return
	}
	s.mac.mu.Lock()
	projects := slices.Clone(s.mac.projects)
	commands := slices.Clone(s.mac.commands)
	online := s.mac.socket != nil
	s.mac.mu.Unlock()
	writeJSON(w, 200, map[string]any{"online": online, "projects": projects, "commands": commands, "paired": peer.ValidKey(s.cfg.PairKey)})
}

func (s *Server) macID() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(s.cfg.PairKey)))
}

func (s *Server) macOnline(dest runtime.PairedDestination) bool {
	s.mac.mu.Lock()
	defer s.mac.mu.Unlock()
	return s.mac.socket != nil && dest.Machine == s.macID() && (dest.Project == "" || slices.Contains(s.mac.projects, dest.Project))
}

func (s *Server) newMacDestination(project string) (runtime.PairedDestination, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return runtime.PairedDestination{}, err
	}
	dest := runtime.PairedDestination{Machine: s.macID(), Project: project, Session: hex.EncodeToString(nonce[:])}
	if !s.macOnline(dest) {
		return runtime.PairedDestination{}, errors.New("Mac offline or project unavailable")
	}
	return dest, nil
}

func (m *pairedMac) respond(id string, reply harness.InteractiveResponse) error {
	m.mu.Lock()
	socket := m.socket
	_, ok := m.jobs[id]
	m.mu.Unlock()
	if !ok || socket == nil {
		return errors.New("Mac run unavailable")
	}
	return socket.Send(macReply{Header: peer.Header{Kind: "reply", ID: id}, Reply: &reply})
}

func (s *Server) runOnMac(ctx context.Context, run *chatRun, emit func(harness.StreamEvent)) error {
	m := &s.mac
	turn := run.turn
	events := make(chan harness.StreamEvent, 256)
	m.mu.Lock()
	socket := m.socket
	if socket == nil || turn.mac.Machine != s.macID() || (turn.mac.Project != "" && !slices.Contains(m.projects, turn.mac.Project)) {
		m.mu.Unlock()
		return errors.New("Mac offline")
	}
	if m.jobs[run.id] != nil {
		m.mu.Unlock()
		return errors.New("duplicate Mac run")
	}
	m.jobs[run.id] = events
	m.pending[run.id] = map[string]harness.PendingRequest{}
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.socket == socket {
			delete(m.jobs, run.id)
			delete(m.pending, run.id)
		}
	}()
	if err := ctx.Err(); err != nil {
		return err
	}
	err := socket.Send(macStart{Header: peer.Header{Kind: "start", ID: run.id}, Session: turn.mac.Session, Project: turn.mac.Project, Prompt: turn.prompt, Model: turn.model, Thinking: turn.thinkingLevel, Interactive: turn.interactive, Disabled: s.toolsOff()})
	if err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			_ = socket.Send(peer.Header{Kind: "stop", ID: run.id})
			return ctx.Err()
		case ev, ok := <-events:
			if !ok {
				return errors.New("Mac disconnected. Check the workspace before retrying.")
			}
			emit(ev)
			if ev.Type == "done" {
				return nil
			}
		}
	}
}

func (m *pairedMac) hasJob(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.jobs[id] != nil
}

func (m *pairedMac) prompts(id string) []harness.PendingRequest {
	m.mu.Lock()
	defer m.mu.Unlock()
	var pending []harness.PendingRequest
	for key, requests := range m.pending {
		if id == "" || key == id {
			for _, req := range requests {
				pending = append(pending, req)
			}
		}
	}
	return pending
}
