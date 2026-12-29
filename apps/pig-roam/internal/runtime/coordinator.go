// SPDX-License-Identifier: MIT
package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"

	"github.com/Pi-in-Go/PiG/chord/delta"
	"github.com/Pi-in-Go/PiG/chord/next/contracts"
	"github.com/Pi-in-Go/PiG/chord/next/host"
	"github.com/Pi-in-Go/PiG/chord/nextnode/plugins"
)

var coordinatorID = regexp.MustCompile("^[a-z][a-z0-9-]{0,63}$")

// pig additive (D671): hold coordinator services for installed packages.
// bindCoordinators holds the local service supplied by each selected coordinator plugin.
// Chord owns its onLive routine, cancels it on replacement and drains it on close.
func (r *Runtime) bindCoordinators(ctx context.Context, node *plugins.NodeHost) {
	if node == nil {
		return
	}
	dirs, err := os.ReadDir(r.userPluginsDir)
	if err != nil {
		r.noteChordError(err.Error())
		return
	}
	next := map[string]*plugins.NodeReference{}
	for _, dir := range dirs {
		id := dir.Name()
		if !coordinatorID.MatchString(id) {
			continue
		}
		if _, err := os.Stat(filepath.Join(r.userPluginsDir, id, "coordinator.ts")); err != nil {
			continue
		}
		typ, err := contracts.Local("pig-roam.coordinator."+id, contracts.LocalDeclaration{Version: 1, Params: contracts.Params{contracts.Prop("dataDir", contracts.Str())}, Members: []contracts.LocalEntry{contracts.Mem("action", contracts.NewMethod(contracts.Str(), contracts.Str()))}})
		if err == nil {
			var ref *plugins.NodeReference
			ref, err = node.Hold(ctx, typ, delta.JsonObjectOf("dataDir", r.dataDir))
			if err == nil {
				next[id] = ref
			}
		}
		if err != nil {
			r.noteChordError("coordinator " + id + ": " + err.Error())
		}
	}
	r.mu.Lock()
	old := r.coordinators
	if r.coordinatorLives == nil {
		r.coordinatorLives = map[string]coordinatorLife{}
	}
	for id, life := range r.coordinatorLives {
		if next[id] == nil {
			life.cancel()
			delete(r.coordinatorLives, id)
		}
	}
	for id := range next {
		if _, exists := r.coordinatorLives[id]; !exists {
			ctx, cancel := context.WithCancel(context.Background())
			r.coordinatorLives[id] = coordinatorLife{ctx, cancel}
		}
	}
	r.coordinators = next
	r.mu.Unlock()
	for _, ref := range old {
		ref.Release()
	}
}

type coordinatorLife struct {
	context.Context
	cancel context.CancelFunc
}

func (r *Runtime) stopCoordinatorLives() {
	for _, life := range r.coordinatorLives {
		life.cancel()
	}
	r.coordinatorLives = nil
}

// CoordinatorAction invokes a live service with a request scoped by the owner endpoint.
func (r *Runtime) CoordinatorAction(ctx context.Context, id string, request any) (json.RawMessage, error) {
	r.mu.Lock()
	ref := r.coordinators[id]
	r.mu.Unlock()
	if ref == nil {
		return nil, errors.New("plugin service unavailable")
	}
	raw, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	value, err := ref.Call("action", string(raw), ctx)
	if err != nil {
		return nil, err
	}
	result, ok := value.(string)
	if !ok || !json.Valid([]byte(result)) {
		return nil, errors.New("invalid plugin response")
	}
	return json.RawMessage(result), nil
}

// notifyConversationDeleted lets a live coordinator discard its conversation-local data.
func (r *Runtime) notifyConversationDeleted(ctx context.Context, id string) {
	r.mu.Lock()
	ids := slices.Collect(maps.Keys(r.coordinators))
	r.mu.Unlock()
	for _, plugin := range ids {
		if _, err := r.CoordinatorAction(ctx, plugin, map[string]string{"event": "conversation-deleted", "conversation": id}); err != nil {
			r.noteChordError("notify " + plugin + " of conversation deletion: " + err.Error())
		}
	}
}

// CoordinatorExtensions returns package-declared Pi extensions belonging to installed coordinators.
func (r *Runtime) CoordinatorExtensions() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var paths []string
	for id, ref := range r.coordinators {
		if ref.State().Value().Kind != host.RefStateLive {
			continue
		}
		dir := filepath.Join(r.userPluginsDir, id)
		raw, err := os.ReadFile(filepath.Join(dir, "package.json"))
		if err != nil {
			continue
		}
		var pkg struct{ Pi struct{ Extensions []string } }
		if json.Unmarshal(raw, &pkg) != nil {
			continue
		}
		for _, entry := range pkg.Pi.Extensions {
			if filepath.IsLocal(entry) {
				paths = append(paths, filepath.Join(dir, entry))
			}
		}
	}
	slices.Sort(paths)
	return paths
}

// SetPluginTurnHandler binds session admission to the local coordinator socket.
func (r *Runtime) SetPluginTurnHandler(handler func(context.Context, map[string]any) (any, error)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.pluginTurn = handler
}
