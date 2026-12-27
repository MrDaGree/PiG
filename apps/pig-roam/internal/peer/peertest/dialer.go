// SPDX-License-Identifier: MIT

// Package peertest exercises the real WebSocket handshake and frames over an in-memory connection.
package peertest

import (
	"bufio"
	"context"
	"net"
	"net/http"
	"net/http/httptest"

	"github.com/gorilla/websocket"
)

// pipeUpgrade runs the real authenticated WebSocket handler without opening a TCP listener.
type pipeUpgrade struct {
	*httptest.ResponseRecorder
	conn   net.Conn
	reader *bufio.Reader
}

func (p *pipeUpgrade) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return p.conn, bufio.NewReadWriter(p.reader, bufio.NewWriter(p.conn)), nil
}

// Dialer runs a fresh HTTP handler per connection. Cancel the client to close the pipe.
func Dialer(h http.Handler) *websocket.Dialer {
	return &websocket.Dialer{NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			reader := bufio.NewReader(server)
			req, err := http.ReadRequest(reader)
			if err != nil {
				return
			}
			h.ServeHTTP(&pipeUpgrade{httptest.NewRecorder(), server, reader}, req)
		}()
		return client, nil
	}}
}
