# Adding a worker service

Use `peer.Accept` in a coordinator GET handler and `peer.Client.Run` on the
outbound worker. Keep the authenticator and routing policy at the endpoint.
Use an independent pairing key for a service with a different trust boundary.

For a feature that shares an existing worker connection, define a message in
the feature package and add a handler to that connection's `peer.Routes`.
For example, a worker that returns its inventory can register this route:

```go
type inventory struct {
    peer.Header
    Commands []string
}

routes["tools.list"] = peer.Decode(func(q peer.Header) error {
    return socket.Send(inventory{
        Header: peer.Header{Kind: "tools.list.result", ID: q.ID},
        Commands: names,
    })
})
```

The coordinator sends `peer.Header{Kind: "tools.list", ID: id}` and binds
`tools.list.result` with `peer.Decode` before calling `socket.Listen(routes)`.
Use a fresh nonempty ID per request and reuse it for related responses.
Keep one read loop. Handlers run in arrival order. Slow work needs a task
owned by the connection, with cancellation and cleanup on disconnect.
Register both ends before sending a new kind. Invalid or unregistered frames
end the connection. A reconnect starts a fresh session and replays no calls.

The Mac adapter owns project discovery, approval decisions, session ownership
and run IDs. `TestPeerRoutesOverOneConnection` exercises two independent
request types without a desktop or chat runtime.
