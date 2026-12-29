# Webhooks plugin

**First release.** The owner creates a “deployment status” route, selects one workspace, binds a secret and previews which event fields will enter a private Roam conversation. An external sender posts a signed JSON event. Roam returns a receipt as soon as the event is durably accepted. The owner can follow the receipt to the run and its answer even if the sender disconnects immediately.

Hermes provides named inbound routes, signature selection, filters, prompt templates and configurable delivery. Start with inbound GitHub events and local Roam results. A second sender adapter should reuse the route and receipt lifecycle with its own published verification rules. Direct outbound delivery, scripts, event coalescing and triggering a saved schedule are later extensions. [Hermes webhooks](https://hermesagent.com/docs/user-guide/messaging/webhooks)

## Unknown senders

An owner can start a ten-minute capture from the inspector before configuring a route. The callback accepts arbitrary HTTP headers and bodies and creates no agent turns. Owners can use GitHub verification, a bearer token, a secret in a named header, or a secret URL for live routes. Generic routes accept JSON, URL-encoded forms and raw UTF-8 text. See the [setup guide](../../plugins.md#memory-scheduling-and-webhooks).

## Route and receipt

| Owner config | Example or rule |
| --- | --- |
| Route and sender | Route slug `deploy`, GitHub signature scheme, vault reference and allowed event `deployment_status`. Pin one scheme per route. A missing secret leaves the route inactive. |
| Filter and projection | Require `deployment_status.state` to equal `success`. Project only `repository.full_name`, `deployment.sha` and `deployment_status.state`. Preview using a local sample. |
| Session destination | Choose an existing private session, create one on first accepted delivery and reuse it, or create a new session for every distinct delivery. The owner chooses the destination in the route editor. |
| Execution | Fixed private workspace, PiG harness, owner-authored instruction and an explicit tool allowlist initially empty. A payload cannot choose a credential, destination, tool, memory scope or template. |

Proposed endpoint is `POST /webhooks/<slug>`. The owner manages routes and sees receipts through an authenticated web facet. Expose only the ingress path through a TLS reverse proxy. Verify proxy and plugin route matching before shipping. Store secret references separately from route data and resolve credentials server-side. Rotation takes effect for the next request. See [Roam vault integration](../../../internal/runtime/secrets_vault.go).

1. Bound body size (proposed 256 KiB), request time and concurrent readers. Verify GitHub's signature over the original body using its documented SHA-256 verification procedure and a constant-time comparison before parsing JSON. Respond uniformly to unknown routes and failed verification. [GitHub webhook verification](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
2. Require the selected event type and delivery ID. Parse JSON, validate required field types and apply exact-match filters. Render an immutable owner instruction and a separate bounded, labelled data block. Missing required fields give a validation error. Ignore authenticated, filtered events without starting a run.
3. Atomically persist the receipt and pending work in one transaction. Key ordinary redeliveries by route and delivery ID. Store a body digest and reject a reused ID with different bytes. GitHub signs the body, so also deduplicate identical signed bodies per route within a proposed seven-day window. This may collapse two legitimate byte-identical events. Expose this trade-off in route setup. Retain deduplication keys for the full window even if execution fails.
4. Respond with an opaque receipt ID. Use 202 for first acceptance, 200 for an existing receipt or filtered event, 400 for malformed input, 404 for unknown or unauthenticated route, 413 for oversized input and 429 with retry guidance when saturated. A storage failure returns 503. Sender responses carry no transcript, owner link or secret. Authenticate owner access to receipt details separately.
5. Dispatch via the [shared run admission contract](../README.md#session-destination). Recheck route state and grants before work starts. Show queued, running, succeeded, failed, interrupted or cancelled with the conversation link in owner history. Redact bodies and credentials from logs. Retain only the approved projection until execution finishes, then delete the queued payload. Disabling the package unregisters ingress, stops new admissions and drains or cancels active work.

## Implementation and proof

- **Ingress first.** Prove a selected coordinator plugin can mount one bounded route while preserving authentication on every owner endpoint. Use published verification fixtures and a real HTTP listener to test an unchanged body, a modified body, wrong secret, missing delivery ID, oversized body, invalid JSON, filtered event and rotation. Test route removal and Apply during a request.
- **Receipts and dispatch.** Replay one delivery concurrently, restart after commit but before response, and disconnect during acknowledgment. Expect one receipt and at most one admitted conversation. Cover ID conflict, identical body with a different ID, full queue, store failure, revoked access and a crash after admission. Make ambiguous execution visible to the owner.
- **Session continuity.** Send two distinct accepted events per mode. Verify two ordered turns in the selected existing session, exactly one bound session under simultaneous first deliveries in create-once mode, and independent histories in fresh mode. Restart and redeliver an event in each mode to verify the same receipt, run and session IDs. Filtered events leave the first-use binding empty. Verify a deleted bound session produces an actionable receipt failure.
- **End-to-end.** In an isolated Roam instance, deliver a signed fixture while every chat is closed. Inspect the exact model input and active tools, verify the answer in the private conversation, and verify a guest cannot inspect its receipt. Flood the fixture route within a bounded load test and measure acknowledgment latency and queue growth with a stalled model. Ship when the ingress remains bounded independently of model latency.
