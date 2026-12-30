# Daily devotional service authority and visible status

User authorization, September 24, 2026: restore and maintain the actual Detroit
current-through-T+7 preparation window and reduce repeated approval requests.
Routine reviewed devotional publication and necessary bounded BibleApp maintenance
are authorized, including isolated repairs, tests, safe commits/pushes to the
existing repository, validated releases to the existing Pages/token service, and
installation of accepted daily/Henry runtime corrections. Do not ask again for
these same routine actions. This supersedes the earlier daily-service blanket ban
on code delivery; it does not override tool enforcement or release validation.

Preserve source review, atomic publication, private content boundaries, sharing,
identities, the immutable version-23 rollback, and required installed-phone gates.
New destinations, new/broader access, purchases, destructive actions, plan redesign,
or work beyond T+7 still need their applicable authorization. Preserve global
Codex permission policy and automatic review. An approval-review `TIMEOUT`
leaves the review undecided and may be resubmitted once in the same wake. A real
denial blocks until the owner decides.

The app computes missing publication directly from the authenticated prepared ID
prefix on every home render, independent of commentary/ESV download success and
selected calendar date. Full payload checks also detect missing components.
See [the approved reader alert rule](#approved-reader-alert-rule) for when a gap
or service failure appears in the header status panel. Dustin alone receives
private operational approval details.

At a new failure or required user decision, prepare a private status candidate:

`node scripts/prepare-service-status.mjs approval_required "What is blocked" "The exact approval needed"`

Other states are `running`, `blocked`, and `ready`. Use short safe prose without
credentials, private IDs, commentary or raw error dumps. The helper only stages
`private-content/automation/staging/service-status/manifest-candidate.json`.
Fetch and compare the existing live manifest immediately before updating it via
the connected Drive tool; preserve every payload pointer and concurrent publication,
then verify exact bytes and authenticated bootstrap status. Never blindly upload
a stale candidate. No new resource, sharing change, or app deployment is needed.
Use `approval_required` only for a specific unresolved decision outside standing
authority. This notice stays visible with its recorded timestamp until the status
is updated. Direct the owner to BibleApp Manager in Codex for the decision. If
status publication is blocked, report the delivery failure directly in the task.

After approval, publish `running`; publish `ready` only after
`npm run service:live-health` passes both the devotional and complete Henry
current-through-T+7 gates. A full-commentary fallback does not complete the service
buffer. Preserve this field in every reading manifest promotion and verify
the resolved state through live bootstrap. The reader evaluates coverage even
when the receipt says `ready`. Keep recording new failures, required decisions
and worsening coverage in the maintenance status.

## Recurring Henry source handoff — September 28, 2026

Standing authorization confirmed by the user in BibleApp Manager on September 28, 2026: send the existing worker’s verified public-domain Matthew Henry (CrossWire MHC 2.2) commentary/headings, public verse references, evidence IDs/hashes and condensation instructions to OpenAI through the existing Codex/ChatGPT login. This explicitly covers today’s study and recurring current-through-seven-days-ahead preparation, including the existing Spark-medium author and eligible Luna-low fallback. The user answered the precise payload-and-destination question with: “Okay I approve that, and also today’s.” Do not ask for this same bounded handoff again. The earlier September 28 export-authorization denial is resolved by this subsequent explicit user answer. Exclude private devotional content, reader comments, Google resource IDs, credentials and embedded Scripture transcription; retain installed source verification, tool restrictions, budgets, independent review and the existing separately authorized private publication gates. This is not a change to global permission policy; any new actual denial must still be reported honestly.

### Proposed clarification pending the owner's December 27 decision

Under the September 28 standing authorization, the existing primary and
controller-eligible fallback lanes send only the controller-verified
public-domain CrossWire MHC 2.2 Matthew Henry commentary and headings for
one packet, its public reading and verse references, plan/packet/source/evidence
identifiers and digests, verse-to-evidence requirements, condensation
instructions and output schema, and repair findings restricted to that same
verified packet. Both lanes send this material to OpenAI Codex through the
existing ChatGPT login within the recurring Detroit current-through-T+7 scope.
The lanes use their separately approved exact models and efforts. Packet
construction excludes embedded Scripture transcription, private devotionals,
reader comments, private Google resource IDs, credentials, and private file
contents. Existing source checks, model budgets, tool isolation and independent
review still apply.

The December 27 automatic denial of the fallback lane awaits the owner's
decision. The proposed recorder preserves the exact denial or timeout code and
UTC attempt time. A denial calls for an `approval_required` status-only update
through the existing publication and readback procedure. A timeout or technical
failure uses the normal heartbeat. The manager records the owner's response
against that denial before treating the decision as resolved. Normal automatic
approval review still governs subsequent launches.

## Approved reader alert rule

On December 26, 2026, the owner said “I approve it” when asked to let the overnight
Henry job run again with the new launcher and timeout fix installed and release
the quieter alert. This work order prepares the frontend release locally.

The header preparation icon and panel appear when today’s or tomorrow’s scheduled
devotional or required Henry layer is missing, the active window is below its
target for complete future days, the most recent run was at least 30 hours ago
or its time is unknown, or service state is `approval_required`. The target is
the smaller of four and the number of future readings in the active window.
When the window has no scheduled readings,
only `approval_required` raises a notice. A complete day includes the devotional
and any required reviewed Henry layer. A full-commentary fallback remains
outstanding Henry work. With a fresh heartbeat, scheduled studies available
for today and tomorrow, the target met, and no required approval, lane failures
are recorded without raising a reader alert. The panel gives both readers the
actual reason for the alert. Detailed lane outcomes, error codes and approval
instructions remain available to Dustin when the panel opens. Existing maintenance
reporting and the requirement for an owner decision on a real approval denial
still apply.

