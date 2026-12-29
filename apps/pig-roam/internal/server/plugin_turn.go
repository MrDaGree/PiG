// SPDX-License-Identifier: MIT
package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/base"
	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/runtime"
)

// pig additive (D671): admit an idempotent, scoped turn for a selected coordinator.
// Only an owner can invoke a plugin's management operation. The local socket accepts work from
// the installed coordinator, independently of the browser which configured it.
func (s *Server) handleCoordinator(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, 405, "POST required")
		return
	}
	if s.cfg.Runtime == nil || s.cfg.Runtime.ThingsWorld() == nil {
		writeJSONError(w, 503, "runtime unavailable")
		return
	}
	var request json.RawMessage
	if status, msg := decodeLimitedJSON(r, 64<<10, &request); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	owner := s.cfg.Runtime.ThingsWorld().MachineOwner()
	var signIn base.SignInId
	if p := s.principalOf(r); p != nil {
		owner = string(p.Person)
		signIn = p.SignIn
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	var target struct{ Workspace string }
	_ = json.Unmarshal(request, &target)
	workspace := target.Workspace
	if project, ok := s.cfg.Runtime.CodingProjectAt(workspace); ok {
		workspace = project.ID
	}
	out, err := s.cfg.Runtime.CoordinatorAction(ctx, r.PathValue("plugin"), map[string]any{"owner": owner, "signIn": signIn, "request": request, "workspace": workspace})
	if err != nil {
		writeJSONError(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, out)
}

type pluginTurnRequest struct {
	Title, Plugin, Owner, SignIn, Operation, Source, Trigger, Destination, Conversation, Workspace, Prompt string
	Tools                                                                                                  []string
}
type pluginReceipt struct {
	Status       string `json:"status"`
	Conversation string `json:"conversation,omitempty"`
	Run          string `json:"run,omitempty"`
}

func pluginRecord(dir string, parts ...string) string {
	raw, _ := json.Marshal(parts)
	key := sha256.Sum256(raw)
	return filepath.Join(dir, "plugin-admissions", hex.EncodeToString(key[:])+".json")
}

func savedReceipt(path string) (pluginReceipt, bool, error) {
	var result pluginReceipt
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return result, false, nil
	}
	if err != nil {
		return result, false, err
	}
	err = json.Unmarshal(raw, &result)
	return result, true, err
}

func (s *Server) pluginTurn(life context.Context, input map[string]any) (any, error) {
	if !s.startRun() {
		return nil, errors.New("coordinator unavailable")
	}
	defer s.bgRunsWg.Done()
	var req pluginTurnRequest
	raw, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(raw, &req); err != nil {
		return nil, err
	}
	rt := s.cfg.Runtime
	if req.Operation == "secret" {
		if !extensionName.MatchString(req.Source) {
			return nil, errors.New("invalid secret name")
		}
		value, ok, err := rt.ResolveSecret("plugin." + req.Plugin + "." + req.Source)
		if err != nil || !ok {
			return nil, errors.New("plugin secret unavailable")
		}
		return map[string]string{"secret": value}, nil
	}
	if req.Operation == "forget" {
		// The coordinator has retained its terminal receipt for the redelivery window.
		s.pluginMu.Lock()
		defer s.pluginMu.Unlock()
		path := pluginRecord(rt.DataDir(), "run", req.Owner, req.Plugin, req.Source, req.Trigger)
		if s.pluginRuns[path] != nil {
			return nil, errors.New("turn still active")
		}
		if req.Destination == "fresh" {
			binding := pluginRecord(rt.DataDir(), "session", req.Owner, req.Plugin, req.Source, "fresh", req.Trigger)
			if err := os.Remove(binding); err != nil && !errors.Is(err, os.ErrNotExist) {
				return nil, err
			}
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		return map[string]bool{"ok": true}, nil
	}
	if s.life.Err() != nil || rt.ThingsWorld() == nil || !rt.ThingsWorld().IsOwner(req.Owner) {
		return nil, errors.New("owner grant unavailable")
	}
	ctx, cancel := context.WithTimeout(life, 5*time.Second)
	defer cancel()
	if req.SignIn != "" && (rt.SignInController() == nil || !rt.SignInController().IsSignInActive(ctx, base.SignInId(req.SignIn))) {
		return nil, errors.New("owner sign-in revoked")
	}
	if req.Operation == "validate" {
		cwd, ok := s.resolveStrictRequestCWD(req.Workspace)
		if !ok || req.Workspace == "" {
			return nil, errors.New("workspace unavailable")
		}
		if _, ok := s.resolveHarness("pig"); !ok {
			return nil, errNoHarness
		}
		if req.Destination == "existing" {
			conv, ok := s.liveConversation(ctx, req.Conversation)
			if !ok || !conv.Private || resolvedFolder(conv.CWD) != cwd || s.harnessOfChat(ctx, conv.ID) != "pig" {
				return nil, errors.New("select a private PiG session in this workspace")
			}
		}
		return map[string]bool{"ok": true}, nil
	}
	if req.Source == "" || req.Trigger == "" || len(req.Trigger) > 256 || len(req.Source) > 256 {
		return nil, errors.New("invalid trigger")
	}
	path := pluginRecord(rt.DataDir(), "run", req.Owner, req.Plugin, req.Source, req.Trigger)
	s.pluginMu.Lock()
	defer s.pluginMu.Unlock()
	receipt, found, err := savedReceipt(path)
	if err != nil {
		return nil, err
	}
	if found {
		if run := s.pluginRuns[path]; run != nil {
			if req.Operation == "cancel" {
				run.cancel()
			}
		} else if receipt.Status == "admitting" || receipt.Status == "running" {
			receipt.Status = "interrupted"
		}
		return receipt, nil
	}
	if req.Operation != "submit" {
		return nil, errors.New("unknown admission")
	}
	if len(s.pluginRuns) >= 8 {
		return pluginReceipt{Status: "busy"}, nil
	}
	if strings.TrimSpace(req.Prompt) == "" || len(req.Prompt) > 64<<10 {
		return nil, errors.New("invalid prompt")
	}
	cwd, ok := s.resolveStrictRequestCWD(req.Workspace)
	if !ok || req.Workspace == "" {
		return nil, errors.New("workspace unavailable")
	}
	h, ok := s.resolveHarness("pig")
	if !ok {
		return nil, errNoHarness
	}
	for _, tool := range req.Tools {
		switch tool {
		case "read", "grep", "find", "ls":
		default:
			return nil, errors.New("unsupported automation tool")
		}
	}
	var conv runtime.DurableConversationSummary
	switch req.Destination {
	case "existing":
		conv, ok = s.liveConversation(ctx, req.Conversation)
		if !ok {
			return nil, errors.New("selected session unavailable")
		}
	case "reuse", "fresh":
		key := req.Source
		if req.Destination == "fresh" {
			key = req.Trigger
		}
		binding := pluginRecord(rt.DataDir(), "session", req.Owner, req.Plugin, req.Source, req.Destination, key)
		prior, bound, err := savedReceipt(binding)
		if err != nil {
			return nil, err
		}
		if bound && prior.Status == "bound" {
			conv, ok = s.liveConversation(ctx, prior.Conversation)
			if !ok {
				return nil, errors.New("bound session unavailable; choose a new destination")
			}
		} else {
			// The durable first entry carries the same binding, allowing an interrupted creation to resume.
			if err = writeJSONFileAtomic(binding, pluginReceipt{Status: "creating"}); err != nil {
				return nil, err
			}
			conv, err = rt.RecoverPrivateBinding(ctx, filepath.Base(binding), req.Title, cwd, bound)
			if err != nil {
				return nil, err
			}
			if err = writeJSONFileAtomic(binding, pluginReceipt{Status: "bound", Conversation: conv.ID}); err != nil {
				return nil, err
			}
		}
	default:
		return nil, errors.New("unknown session destination")
	}
	if !conv.Private || resolvedFolder(conv.CWD) != cwd || s.harnessOfChat(ctx, conv.ID) != "pig" {
		return nil, errors.New("select a private PiG session in this workspace")
	}
	s.admissionMu.Lock()
	defer s.admissionMu.Unlock()
	if state := s.chatStateOf(conversationKey(conv.ID)); state.RunID != "" || len(state.Queued) > 0 {
		return pluginReceipt{Status: "busy"}, nil
	}
	receipt = pluginReceipt{Status: "admitting", Conversation: conv.ID, Run: randomHexID("plugin-")}
	if err = writeJSONFileAtomic(path, receipt); err != nil {
		return nil, err
	}
	turn := chatTurn{conversation: conv.ID, cwd: cwd, harness: h, prompt: req.Prompt, automated: true, grantedTools: req.Tools, runID: receipt.Run, signIn: base.SignInId(req.SignIn)}
	run, err := s.startTurn(ctx, turn, "")
	if err != nil {
		receipt.Status = "failed"
		return receipt, writeJSONFileAtomic(path, receipt)
	}
	if s.pluginRuns == nil {
		s.pluginRuns = map[string]*chatRun{}
	}
	s.pluginRuns[path] = run
	receipt.Status = "running"
	s.bgRunsWg.Add(1)
	stop := context.AfterFunc(life, run.cancel)
	go func() { defer s.bgRunsWg.Done(); defer stop(); s.finishPluginReceipt(path, run, receipt) }()
	return receipt, nil
}

func (s *Server) finishPluginReceipt(path string, run *chatRun, receipt pluginReceipt) {
	<-run.done
	s.pluginMu.Lock()
	defer s.pluginMu.Unlock()
	delete(s.pluginRuns, path)
	receipt.Status = run.outcome
	if receipt.Status == "" {
		receipt.Status = "failed"
	}
	if err := writeJSONFileAtomic(path, receipt); err != nil {
		s.recordLog("error", "plugins", fmt.Sprintf("save completion for %s: %v", receipt.Run, err))
	}
}
