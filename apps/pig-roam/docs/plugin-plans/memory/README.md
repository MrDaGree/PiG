# Memory plugin

**First release.** In a private PiG chat, say “Remember that I prefer metric units.” A successful tool result identifies the saved preference. Open a new private chat and ask for a recipe. The model receives the preference before its first answer. The owner can inspect, correct and forget the entry even if a model is unavailable.

Hermes keeps bounded user and agent notes, freezes their prompt representation at session start and reports the live result of edits. Adopt those semantics. Roam adds a second boundary because people can share a conversation or run sessions in different workspaces. [Hermes persistent memory](https://hermesagent.com/docs/user-guide/features/memory) · [Roam shared chats](../../../internal/server/shared_chats.go)

## What persists and who can read it

| Target | Meaning | Proposed scope | Initial limit |
| --- | --- | --- | --- |
| user | Owner preferences such as units and response style | Instance and stable owner identity across private workspaces | 1,375 Unicode code points |
| memory | Project facts and durable working conventions | Instance, owner and stable workspace identity | 2,200 Unicode code points |

Bind identity, workspace, conversation and private audience at the coordinator. Exclude shared conversations, guest turns, unattended runs and unknown scope from both reads and writes. Recheck at every turn and mutation. Before allowing a private chat that received memory to become shared, require a fresh shareable conversation without the private history. Verify all sharing paths, including links and branches, before enabling injection. Removing a fact affects future injection. Past model replies or transcripts may already contain it.

Use one plugin-owned transactional store under the coordinator instance data directory, outside project files. Each entry has an opaque ID, target, scope, text and insertion order. Each scope has a revision. Count the canonical rendered entries including their separators and excluding block headers. Keep data out of diagnostics and the tool inventory. Store secrets in the existing vault. Give the owner a local list, usage counter, edit, delete and clear-by-scope control with confirmation for clearing.

## Tool and prompt contract

Register a PiG tool named `roam_memory`. For example, a successful call with `{"target":"user","operations":[{"action":"add","content":"Prefers metric units"}]}` commits before returning the live entries, revision and usage. Patch accepts a unique old text span and replacement. Remove accepts an entry ID or a unique matching span. Reject empty entries, missing or ambiguous matches and repeated patch spans. Evaluate a batch in order against one target, enforce the final budget and commit all changes together. Return usage, excess and scoped live entries on overflow. Never evict older facts implicitly. Owner edits use an expected revision and return a conflict with the latest state on stale edits.

Load enabled stores together on first use of a private conversation. Persist the snapshot with its conversation identity, then reuse identical bytes for its subsequent print turns, including after restart. Inject a clearly delimited reference block through the prompt hook. An empty store contributes no block. Tool results reflect committed edits immediately. A new conversation captures the latest revisions. For explicit owner deletion, purge affected saved snapshots and rebuild on next turn. Disable bypasses even cached snapshots. Decide separately whether to send change notices into other open chats or refresh on compaction. [Roam print launcher](../../../plugins/pig.sh) · [extension hook example](../../../plugins/ponytail/pi-extension/index.js)

## Implementation and proof

1. Trace two turns in one saved conversation through the [harness runner](../../../internal/harness/runner.go). Verify a trusted scope survives the process boundary, including on resume. If a generic context handoff is needed, review it first. First ship gate is an explicit write in an owner-private chat. Proactive capture and approval queues can follow after owner controls.
2. Implement the scoped store and register the tool and prompt hook. Race two sessions changing the same target. Prove no lost updates, partial batches or cross-scope reads. Test empty stores, emoji at the limit, multiline entries, duplicate spans, restart after commit and a failed disk write.
3. Add owner controls through a web facet. Drive a real Roam chat with a recording model fixture and inspect the actual provider request. Verify stable bytes on turn two, revised bytes in a fresh chat, no private text in a second workspace's project block, and no block or tool access for a guest, a shared chat or automation. Test edit, delete, disable, re-enable and uninstall with persisted state.
4. Ship after measuring added prompt size, cold-read latency and storage growth across resumed chats. Dispose snapshots when conversations are deleted. Uninstall stops access and preserves the owner store until explicit erase.

**Review choice.** Start with curated notes and preferences. Search across past transcripts and external semantic-memory providers introduce distinct consent, indexing and deletion contracts and can ship separately.
