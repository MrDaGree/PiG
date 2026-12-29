# Scheduling plugin

**First release.** An owner creates a weekday brief with `30 8 * * 1-5` in `America/New_York`, previews the next three dates and saves it. Alternatively, the owner selects a heartbeat every 30 minutes and supplies a standing instruction such as “Check the open release checklist and report blockers.” Both run with the browser closed while the coordinator is online. The owner can inspect the private result, pause, edit, resume, cancel a run or delete the job.

Hermes supports recurring and one-shot jobs, management operations and result delivery. The proposed Roam release delivers into private Roam conversations. Its heartbeat is an interval execution of an owner-authored instruction. Cross-platform delivery, script jobs and natural-language date parsing can follow independently. [Hermes scheduled tasks](https://hermesagent.com/docs/user-guide/features/cron)

## Trigger contract

| Mode | Accepted input | Due-time rule |
| --- | --- | --- |
| Cron | Five fields, minute through weekday, plus a required IANA zone | Support numeric lists, ranges, steps and wildcards. Restricted day-of-month and weekday combine with OR. Skip nonexistent local minutes and run only the first occurrence of a repeated local minute. Reject unknown zones or unsupported syntax before save. |
| Heartbeat | Whole-minute interval of at least one minute and a standing prompt | First due one interval after activation. Advance from the original UTC anchor so runtime duration and restarts do not shift the cadence. |

The job editor offers **Use an existing session**, **Create once and reuse**, and **New session every run** for both cron and heartbeat. For example, bind a release heartbeat to the existing release chat so each check can see earlier findings. Run now follows the same [session destination rules](../README.md#session-destination) as a timed occurrence.

Show the next three occurrences in the selected timezone and UTC on preview. Persist job ID, owner, workspace, harness, prompt, scoped tools, session destination, trigger, enabled state, revision, anchor and next due instant. Key an occurrence by job ID, schedule revision and intended UTC instant. A manual run has its own request ID and leaves the schedule intact.

## Coordinator and recovery

1. An owner web facet writes jobs through authorized package operations. Scheduling tools, if exposed to the model later, use the same validation and owner-visible preview. Validate the selected workspace and tool permissions at creation and again at dispatch.
2. The coordinator owns one cancellable wake-up for the earliest due job. On wake or restart, atomically claim due work, advance the cursor and insert its occurrence record. Coalesce missed ticks into the latest due occurrence per job and record the number skipped. Use the store's uniqueness and claim rules when two workers wake together.
3. Pass the occurrence key into the [shared run admission contract](../README.md#session-destination). One active run per job. If active at the next due time, record a skipped-overlap occurrence. Bound concurrent runs across jobs and the pending backlog. Expose backlog, skips and admission failures in run history.
4. Pause prevents new admissions, edit invalidates queued work from older revisions, and resume computes its first future tick. Recheck revision immediately before admission. Pause or delete lets an admitted run finish unless the owner selects Cancel. Revocation cancels active work. Disable or reapply stops the timer and drains the worker before a successor claims more work.
5. Each run records intended time, actual start, finish, outcome, skip reason and private conversation link when admitted. A heartbeat may return a structured “nothing to report” outcome. Keep that run in history and suppress the notification. Limit retained history by age and count and expose the retention policy in the inspector.

## Delivery slices and acceptance

- **Clock and store.** Implement the preview and due calculation once. Use a fake clock to cover leap day, month boundaries, both DST transitions, a backward clock change, a long shutdown and an invalid expression. Compare persisted due instants with preview output. Benchmark wake-up and claim time at 10,000 jobs with clustered due dates.
- **Unattended run.** Use a local fixture model, an isolated instance and no open browser. Schedule a brief, observe exactly one saved conversation, restart at each claim/admission/result boundary and verify the recovery state. Include a blocked provider, revoked owner, full queue and overlapping heartbeat. Prove destructive or interactive tools outside the granted set cannot run.
- **Session continuity.** Run two distinct occurrences in each mode, restarting the coordinator between them. Verify that the existing session keeps its earlier human turn, create-once yields one new session containing both turns, and fresh mode yields two distinct sessions. Inspect the second model request for the expected history. Retry an occurrence in each mode and verify the same run and session IDs. A skipped heartbeat must leave a first-use binding empty.
- **Owner controls.** Install, create, preview, run now, pause, edit, resume, cancel and remove through the real UI. Confirm a second user cannot enumerate or run jobs, and disabling the package leaves no timer. Verify local and Docker runs with persistent instance storage. Use [chat queue handling](../../../internal/server/chat_queue.go) as the caller boundary.
