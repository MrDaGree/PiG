// SPDX-License-Identifier: MIT

package peer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/Pi-in-Go/PiG/apps/pig-roam/internal/peer/peertest"
	"time"
)

func TestIndependentServicesShareRoutes(t *testing.T) {
	// Neither payload needs to import the other or know which kind it handles.
	type file struct {
		Header
		Path string
	}
	type progress struct {
		Header
		Percent int
	}
	var seen []string
	routes := Routes{
		"files.stat":      Decode(func(m file) error { seen = append(seen, m.ID+" "+m.Path); return nil }),
		"render.progress": Decode(func(m progress) error { seen = append(seen, fmt.Sprintf("%s %d", m.ID, m.Percent)); return nil }),
	}
	for _, raw := range []string{
		`{"Kind":"render.progress","ID":"1","Percent":25}`,
		`{"Kind":"files.stat","ID":"2","Path":"part.step"}`,
		`{"Kind":"render.progress","ID":"1","Percent":100}`,
	} {
		if err := routes.dispatch(json.RawMessage(raw)); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range []string{
		`{"ID":"2"}`, `{"Kind":"files.stat"}`, `{"Kind":"files.stat","ID":"2","Path":[]}`,
		`{"Kind":"unregistered","ID":"3"}`, `null`, `{`,
	} {
		if err := routes.dispatch(json.RawMessage(bad)); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	if !slices.Equal(seen, []string{"1 25", "2 part.step", "1 100"}) {
		t.Fatal(seen)
	}
}

func TestPairingOriginAndEndpoint(t *testing.T) {
	key := strings.Repeat("a", 32)
	for _, origin := range []string{"https://host.example", "https://host.example:9090/", "http://[::1]:8989", "http://localhost:9898"} {
		client := Client{Origin: origin, Path: "/api/files/connect", Key: key}
		address, headers, err := client.endpoint()
		if err != nil || address != "ws"+strings.TrimPrefix(strings.TrimSuffix(origin, "/"), "http")+client.Path || headers.Get("Origin") != strings.TrimSuffix(origin, "/") || headers.Get("Authorization") != "Bearer "+key {
			t.Fatalf("peer address %s: %v", address, err)
		}
	}
	for _, origin := range []string{"http://outside.example", "https://account@host.example", "https://host.example/?key=value", "https://host.example/path", "wss://host.example", ""} {
		if _, _, err := (Client{Origin: origin, Path: "/worker", Key: key}).endpoint(); err == nil {
			t.Fatalf("accepted %s", origin)
		}
	}
	for _, bad := range []string{"", key[:31], key + "\r\n"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/worker", nil)
		req.Header.Set("Authorization", "Bearer "+bad)
		if err := Accept(t.Context(), rec, req, bad, nil); err == nil || rec.Code != http.StatusForbidden {
			t.Fatal("invalid key enabled pairing")
		}
	}
}

func TestPeerRoutesOverOneConnection(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	key := strings.Repeat("b", 64)
	type query struct {
		Header
		Name string
	}
	type answer struct {
		Header
		Size int
	}
	done := make(chan error, 1)
	dialer := peertest.Dialer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		done <- Accept(ctx, w, r, key, func(ctx context.Context, s *Socket) error {
			if err := s.Send(query{Header{"files.size", "one"}, "part.step"}); err != nil {
				return err
			}
			return s.Listen(Routes{
				"files.size.result": Decode(func(a answer) error {
					if a.ID != "one" || a.Size != 9 {
						return errors.New("wrong file size or ID")
					}
					return s.Send(Header{"health.check", "two"})
				}),
				"health.ready": Decode(func(h Header) error {
					if h.ID != "two" {
						return errors.New("wrong health ID")
					}
					cancel()
					return nil
				}),
			})
		})
	}))

	client := Client{Origin: "http://127.0.0.1", Key: key, Path: "/worker", Dialer: dialer}
	err := client.Run(ctx, io.Discard, func(ctx context.Context, s *Socket) error {
		return s.Listen(Routes{
			"files.size":   Decode(func(m query) error { return s.Send(answer{Header{"files.size.result", m.ID}, len(m.Name)}) }),
			"health.check": Decode(func(m Header) error { return s.Send(Header{"health.ready", m.ID}) }),
		})
	})
	if err != nil || !errors.Is(ctx.Err(), context.Canceled) {
		t.Fatalf("worker shutdown: %v %v", err, ctx.Err())
	}
	if err := <-done; err == nil {
		t.Fatal("cancellation did not interrupt reader")
	}
}
