// SPDX-License-Identifier: MIT

package peer

import (
	"encoding/json"
	"errors"
	"fmt"
)

// Header keeps correlation independent of the service payload. Embed it in each
// request or response. A service can stream multiple messages with the same ID.
type Header struct {
	Kind string
	ID   string
}

// Routes is local to a connection. Keys are exact wire kinds. The empty key
// explicitly opts into receiving untagged events from an existing protocol.
type Routes map[string]func(json.RawMessage) error

// Decode binds one concrete payload type to a route.
func Decode[T any](fn func(T) error) func(json.RawMessage) error {
	return func(raw json.RawMessage) error {
		var value T
		if err := json.Unmarshal(raw, &value); err != nil {
			return err
		}
		return fn(value)
	}
}

func (r Routes) dispatch(raw json.RawMessage) error {
	var header Header
	if err := json.Unmarshal(raw, &header); err != nil {
		return err
	}
	if header.ID == "" {
		return errors.New("missing message id")
	}
	handle := r[header.Kind]
	if handle == nil {
		return fmt.Errorf("unknown message kind %q", header.Kind)
	}
	return handle(raw)
}

// Listen dispatches in wire order. Handlers should start owned tasks for slow
// work so that control messages and WebSocket pongs keep flowing.
func (s *Socket) Listen(routes Routes) error {
	for {
		var raw json.RawMessage
		if err := s.Read(&raw); err != nil {
			return err
		}
		if err := routes.dispatch(raw); err != nil {
			return err
		}
	}
}
