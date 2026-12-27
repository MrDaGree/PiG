// SPDX-License-Identifier: MIT

// Package peer connects an outbound worker to a coordinator. Each connection
// owns its own protocol state. Reconnecting never retries a request.
package peer

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Socket has one reader. Any number of tasks may send concurrently.
type Socket struct {
	conn    *websocket.Conn
	writeMu sync.Mutex
}

// Handler owns the read loop. Cancel and join any work it starts before returning.
type Handler func(context.Context, *Socket) error

// Serve takes ownership of an upgraded connection, including on cancellation.
func Serve(parent context.Context, conn *websocket.Conn, handler Handler) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	defer conn.Close()
	conn.SetReadLimit(16 << 20)
	refresh := func(string) error { return conn.SetReadDeadline(time.Now().Add(75 * time.Second)) }
	if err := refresh(""); err != nil {
		return err
	}
	conn.SetPongHandler(refresh)
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		defer conn.Close()
		defer cancel()
		ticker := time.NewTicker(25 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					return
				}
			}
		}
	}()
	defer func() { cancel(); <-stopped }()
	return handler(ctx, &Socket{conn: conn})
}

// Send serializes JSON writes. A broken write invalidates the whole connection.
func (s *Socket) Send(value any) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	err := s.conn.WriteJSON(value)
	if err != nil {
		s.conn.Close()
	}
	return err
}

// Read receives a single JSON message, for example the service's initial greeting.
func (s *Socket) Read(dst any) error { return s.conn.ReadJSON(dst) }

// ValidKey returns whether a pairing secret is enabled and usable as a bearer token.
func ValidKey(key string) bool {
	return len(key) >= 32 && !strings.ContainsAny(key, " \t\n\r")
}

// Accept authenticates before upgrading. The caller owns route and origin policy.
func Accept(ctx context.Context, w http.ResponseWriter, r *http.Request, key string, handler Handler) error {
	if !ValidKey(key) || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key)) != 1 {
		http.Error(w, "pairing refused", http.StatusForbidden)
		return errors.New("pairing refused")
	}
	conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
	if err != nil {
		return err
	}
	return Serve(ctx, conn, handler)
}

// ValidOrigin allows HTTPS or local development on loopback.
func ValidOrigin(u *url.URL) bool {
	if u == nil || u.Hostname() == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" || u.Path != "" && u.Path != "/" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && (net.ParseIP(u.Hostname()).IsLoopback() || u.Hostname() == "localhost")
}

// Client opens a fresh session on each connection. Path is local configuration,
// never supplied by the remote peer. Dialer defaults to websocket.DefaultDialer.
type Client struct {
	Origin string
	Path   string
	Key    string
	Dialer *websocket.Dialer
}

func (c Client) endpoint() (string, http.Header, error) {
	u, err := url.Parse(c.Origin)
	if err != nil || !ValidOrigin(u) || !ValidKey(c.Key) || !strings.HasPrefix(c.Path, "/") || strings.ContainsAny(c.Path, "?#") {
		return "", nil, errors.New("invalid peer origin, path or pairing key")
	}
	origin := u.Scheme + "://" + u.Host
	u.Scheme = "ws" + strings.TrimPrefix(u.Scheme, "http")
	u.Path = c.Path
	headers := http.Header{"Authorization": {"Bearer " + c.Key}, "Origin": {origin}}
	return u.String(), headers, nil
}

// Run reconnects after a dropped connection until the caller cancels it.
func (c Client) Run(ctx context.Context, log io.Writer, handler Handler) error {
	address, headers, err := c.endpoint()
	if err != nil {
		return err
	}
	dialer := c.Dialer
	if dialer == nil {
		dialer = websocket.DefaultDialer
	}
	for ctx.Err() == nil {
		conn, res, err := dialer.DialContext(ctx, address, headers)
		if err == nil {
			err = Serve(ctx, conn, handler)
		} else if res != nil {
			res.Body.Close()
			err = fmt.Errorf("pairing failed: HTTP %d", res.StatusCode)
		}
		if ctx.Err() != nil {
			break
		}
		fmt.Fprintf(log, "Worker disconnected: %v; reconnecting\n", err)
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
	return nil
}
