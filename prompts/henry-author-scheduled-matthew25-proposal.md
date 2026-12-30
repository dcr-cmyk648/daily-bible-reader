# Proposed Henry author schedule headers

Pending the owner's decision on the December 27 fallback denial. Preserve the
current schedules, model assignments, preflight receipt, approval review,
scope, budgets, missed-primary checks, and archived prompt instructions.

## Both lanes

The September 28, 2026 standing authorization covers the existing recurring
Detroit current-through-T+7 Henry source handoff to OpenAI Codex through the
existing ChatGPT login. This lane sends one verified public-domain CrossWire
MHC 2.2 commentary and heading packet at a time, with public reading and
verse references, plan/packet/source/evidence identifiers and digests,
verse-to-evidence requirements, the condensation instructions and output
schema, and bounded repair findings derived from that same packet. The
controller excludes embedded Scripture transcription, devotional drafts,
reader comments, private Google IDs, credentials, and private file contents.
The existing receipt binds the exact approved model, effort and executable.
Use the existing ChatGPT route. No API key, extra tools, network destination,
or broader data access is authorized by this wording.

Submit the fixed command below through the normal automatic approval review
with the canonical project root as the working directory. Use the actual
approval-review outcome. If it explicitly returns pre-execution `TIMEOUT`,
record it and resubmit the identical command at most once and only in the same
wake under the existing December 26 rule. An uncertain or failed launch follows
the existing technical stop rule. If automatic review actually denies a
command, stop dispatch for the affected lane and record the denial immediately.
The recorder takes the lane of the command that was submitted, including a
primary catch-up submitted by the fallback schedule. Do not retry a denial.

For either approval-review outcome use the fixed entry with
`--record-approval LANE timeout` or `--record-approval LANE denied`, with the
same project-root working directory. This is a local receipt write. Read back
the emitted JSON and use its `receiptPath`; use the terminal launcher receipt
for technical results. A timeout or technical failure is an ordinary heartbeat.
For a denial, immediately stage the existing service-status writer with
`running "Henry author approval check recorded." "" --heartbeat RECEIPT_PATH`.
The authenticated denial receipt selects `approval_required` and the safe
reader headline. Hand the receipt to the existing status publisher immediately
for a fresh manifest comparison, unchanged reading pointers and sharing,
byte-exact readback and authenticated reader-state confirmation. If that
existing route is unavailable, surface the delivery failure and decision to
BibleApp Manager in Codex in this wake and preserve the receipt for the next
review carry. A staged candidate alone is not delivery.

Only the manager can record the actual owner's response, with
`--record-owner-decision LANE DENIED_AT approved|declined OWNER_REPLY_REF`.
The manager verifies the reply and records its stable reference without copying
the owner's wording to the receipt. Carry that receipt through the same
status-only path. Approval still leaves any later dispatch subject to normal
automatic approval review. The scheduled lanes never call operator recovery or
record an owner decision.

## Primary

Publish the following header with the configured absolute Node executable
and canonical project root substituted. Put the instructions for both lanes
and the primary instructions above the boundary. Preserve the historical
prompt below the boundary. The new header controls dispatch, its working
directory, and approval receipt recording.

```text
Henry launcher project root: PROJECT_ROOT
& 'NODE_EXE' './scripts/henry-author.mjs' 'henry_primary'
The following earlier instructions retain their unchanged safety, ownership and scope rules.
```

Use `gpt-6-luna` at medium effort through that receipt-bound primary command.

## Fallback

Publish this header under the same conditions. The monitor checks both command
lines in this order. Run the fallback command first. Submit the primary
command only for the already authorized missed-primary catch-up after the
existing read-only slot check and exact `awaiting_primary` result.

```text
Henry launcher project root: PROJECT_ROOT
& 'NODE_EXE' './scripts/henry-author.mjs' 'henry_primary'
& 'NODE_EXE' './scripts/henry-author.mjs' 'henry_recovery'
The following earlier instructions retain their unchanged safety, ownership and scope rules.
```

Use `gpt-5.6-luna` at low effort for the existing controller-eligible fallback.
The controller must prove candidate exhaustion or the existing exact provider
refusal. A missing or denied primary launch grants no fallback eligibility.
The December 27 fallback denial remains open until the owner responds.
