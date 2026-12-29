# Proposed PiG Roam plugins

Start with **Memory**. A user can prove its value in two chats, and it can ship independently. Build Scheduling next to establish how an unattended run gets a private conversation, a bounded set of tools and a durable result. Webhooks can reuse that run path. Each plugin is separately installed and enabled. These are implementation proposals for review.

| Spec | First usable outcome | First dependency to prove |
| --- | --- | --- |
| [Memory](memory/README.md) | Ask Roam to remember a preference, open a new private chat, inspect the preference it actually received. | Carry trusted conversation identity and sharing state into a PiG extension across fresh print processes. |
| [Scheduling](scheduling/README.md) | Schedule a weekday brief or a periodic check, close the browser and return to its run history. | Own a clock and admit a scoped turn on the coordinator across restarts. |
| [Webhooks](webhooks/README.md) | A signed deployment event produces a single private Roam report with a link from the delivery receipt. | Authenticate external ingress separately from owner configuration and persist the receipt before acknowledging it. |

## Packaging and host work

Classify all three as optional product behavior in separately selected Packages. Use ordinary PiG extension registration for tools and prompt hooks and a Roam web facet for owner controls. Keep product policy, schema, prompts and UI in the packages. Install them explicitly on the coordinator. The initial target is the PiG harness. Other harnesses can join once their scope, prompt and tool controls pass the same tests. See [plugin authoring](../plugin-authoring.md) and [Roam plugin layout](../plugins.md).

For Scheduling and Webhooks, first load a minimal coordinator component through the supported plugin path and demonstrate activation, cancellation, drain and reapply with the browser closed. Bundling a server facet proves compilation only. If it cannot own background work or submit an authorized turn, document the missing operation and review the smallest inert host capability before implementing either feature. Use the existing admission, revocation, transcript and cancellation paths as the reference. A plugin must never simulate an owner login. See [chat turns](../../internal/server/chat_turn.go), [queue](../../internal/server/chat_queue.go) and [sign-in and session access](../../internal/base/session_access.go).

## Session destination

Each schedule and webhook route stores its own owner-selected destination. The same choices apply to cron, heartbeat, Run now and accepted webhook deliveries.

| Choice | First admitted turn | Later distinct triggers |
| --- | --- | --- |
| Use an existing session | Append to the private session the owner picked in this workspace and harness. | Continue that session with its saved history. |
| Create once and reuse | Create a private session and durably bind its ID to this job or route at first admission. | Continue the bound session, including after restart or pause and resume. |
| New session every run (proposed default) | Create a private session for the trigger. | Create a separate session with independent history for each distinct trigger. |

Serialize first-use binding with admission so simultaneous triggers cannot create competing sessions. Queue turns targeting the same session through Roam's normal session queue, including when a person or a different automation is using it. Record the session ID and turn/run ID on each occurrence or receipt. Reused history is visible to the model, with the automation's tool grants and memory-injection settings applied to the new turn.

Recheck session access, workspace, harness and private audience at admission. If a selected or previously bound session was deleted or became ineligible, show the failure and let the owner choose a destination. Preserve the binding across unrelated config edits. An explicit destination change applies to future triggers. Pin the destination choice on each accepted trigger so a retry cannot change its target.

A durable trigger key resolves to a single admission and conversation ID across retries. At the point of admission, atomically persist this association or provide an equivalent idempotent get-or-create operation. Recheck current authorization at dispatch. After a crash with uncertain model or tool effects, reconcile by run ID and report an interrupted run where the outcome is unknown. Automatic resubmission requires proof that admission never happened. Neither automation receives personal memory by default.

Keep these plans outside the plugin discovery directory. On implementation, record the additions in the [additive features ledger](../../../../docs/additive-features.md), mark production decisions and verify that an instance without the selected packages acquires no new tools, prompt text, timers or routes. Any proposed host changes need an independent test with the plugins absent. The behavioral reference is the [Hermes feature guide](https://hermesagent.com/docs/user-guide/features/overview).
