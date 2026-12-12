# Daily content automation runbook

Current publication isolation: the initial manifest-backed audit uses
`npm run validate:private -- --require --manifest-backed` after `prefix:reconcile`.
Do not let a retained unpublished draft block unrelated already-published work.
The command constructs an exact published-prefix snapshot and runs the same full
private validator against it, preserving all excluded files. Henry-only publishers
run `npm run check:published` and `npm run bundle:private -- --manifest-backed`;
the wrapper invokes the unchanged complete `npm run check`. Daily candidates use
ordinary strict validation and `npm run check` after their single prefix extension.
Never widen the published prefix to make an unrelated pending draft pass.

On Cortan, the installed manager-approved offline bootstrap replaces the historical
Mac fetch/worktree instructions below. The daily lane attaches a reviewed Henry
layer or a verified complete-commentary link; it never waits for or starts Henry
generation. The separate installed Henry controller owns authoring and review.

This runbook operates the authorized current-through-T+7 lane. Every work order still authorizes exactly one reading and one atomic publication. A caught-up run prepares only the newly entering T+7 reading; a recovery run reevaluates after each successful exact readback and may drain earlier missing or stale readings sequentially until the eight-reading horizon is complete. It never runs inside the reader and never uses an OpenAI API key. Work in an isolated task worktree. A scheduled run may begin in a dirty shared checkout; leave it untouched, fetch and verify `origin/main`, and create a temporary worktree from that ref. Resolve the canonical checkout from the absolute Git common directory, then link the ignored private directories to its existing stores. Verify those targets before creating the ignored links; never create empty substitute stores. Do not generate or publish from the dirty shared checkout.

## 1. Resolve the exact work order

```sh
npm run prefix:reconcile
npm run validate:private -- --require
npm run study:next
```

Reconciliation runs before evaluation and before any Henry ensure request. It derives readiness only from the private manifest's exact contiguous active-calendar prefix, verifies the matching local Markdown/metadata hashes, and idempotently advances the tracked prepared plan plus testing allowlist to that prefix. The complete private-content validator runs immediately afterward and must pass before evaluation. A manifest gap, unknown or out-of-prefix ID, tracked tamper, missing or invalid local artifact, or attempted contraction stops the lane; the private manifest is never changed.

Validate the result against `schemas/rolling-study-work-order.schema.json`.

- `none`: the whole current-through-T+7 horizon is ready; run the lightweight validation/readback audit and report no change.
- `plan_complete`: report completion; do not invent a next plan.
- `prepare_publish`: work only on `reading.readingId`, which is the earliest missing or stale record in the current-through-T+7 horizon.

The complete active calendar is compiled into the current backend, so the daily lane never invents a calendar entry. `planExtensionRequired` now refers only to the separate rollback-compatible private prepared-prefix plan. If it is true and the named reading is the next contiguous private-prefix entry, run `npm run prefix:extend -- --today <YYYY-MM-DD>` immediately before manifest promotion. The command atomically advances both the prepared plan and `testingReadingIds`; it rejects reordered, unknown, or ahead-of-plan configuration. If a prior interrupted run already advanced the plan but left that allowlist as a shorter exact prefix, rerunning the command repairs only the allowlist and does not append another reading. If an earlier prefix entry is missing, stop and report that first gap rather than skipping it. This preserves older deployments' exact private plan/manifest contract without changing the compiled calendar schedule.

## 2. Prepare the complete study

Invoke `$draft-daily-commentary` with the unchanged rolling work order. Read all workflow documents required by the skill. Work only in ignored private staging and the canonical ignored source registry.

The daily surface needs a brief standalone orientation, ESV reference only, one coherent main synthesis, one representative verse reference, and a concrete one-sentence action. The deep study uses custom headings suited to the passage and numbered citations. Set `generation.contentProtocolVersion` to the canonical `daily-study-protocol/v1` and record exactly one `componentAssessments.historicalContext` decision. When meaningful reading-specific archaeological or historical evidence exists, set it to `included` and add both exact H3 layers: `### Archaeological and historical context` as a concise preview and `### Archaeological and historical context — expanded study` as a separately researched dossier. Set it to `not_material` only with a concise rationale and neither layer. A prepared study with the preview must also have the expanded dossier, which uses distinct materially fuller prose, at least two custom H4 topical headings, evidence-versus-inference boundaries, inline claim citations, and a nearby bibliography; never duplicate or mechanically stretch the preview. Writing should be content-rich and readable, aimed at highly educated Christian readers, confessional without pretending difficult evidence does not exist, and practical without filler. Secular or anti-supernatural critical proposals appear only when notably influential and are assessed rather than treated as neutral default explanations. Spark remains limited to the Matthew Henry verse-by-verse layer, not either historical-context layer.

For the Henry layer, write the unchanged one-reading `mhc-ensure-request/v1` packet to ignored private staging, validate it against `schemas/mhc-ensure.schema.json`, and run:

```sh
npm run mhc:ensure -- --request private-content/automation/staging/<readingId>/mhc-ensure-request.json
node scripts/review-mhc-schedule.mjs prepare --reading <readingId>
```

The request must name only the rolling work order's reading, use `gpt-5.3-codex-spark`, and retain `only_if_missing: true`. Ensure resolves from the complete active calendar only after verifying the fixture-backed prepared plan as its exact ordered prefix; an out-of-prefix request may contain only the immediate next active-calendar entry. This lookup never extends the prefix or moves the manifest. Do not pass `--max-retries`: scheduled ensure itself enforces one Spark child followed by at most one eligible Luna-low child. Each child uses a fresh schema-only SQLite state containing no thread/content rows, so the scheduler neither touches the parent database nor rebuilds its rollout history. The interactive `schedule-next` command intentionally accepts only today or tomorrow and is not the T+7 automation entrypoint.

Read the complete private `audit.md`, compare every condensation with its cited atom(s), and correct the general generation controller before regenerating if a recurring defect exists. Record any isolated wording corrections in the candidate, retain their reasons, set the candidate to `approved` only after the complete comparison, and apply that one hash-bound record once. Do not apply an `in_review` candidate and then prepare a second approval record: the canonical approval must remain bound to the raw generated bytes and retain every correction so later rebuilds can replay it.

```sh
node scripts/review-mhc-schedule.mjs apply \
  --reading <readingId> \
  --review private-commentary/mhc/schedule/<readingId>/review-candidate.json
node scripts/sync-latest-mhc.mjs \
  --reading <readingId> \
  --metadata private-content/bridge/celebration-y3q4/<readingId>.metadata.json
```

The apply command rejects stale/reordered generation bytes and updates the checksum-bound private Henry library. A later schedule rebuild must reproduce the reviewed wording by replaying the same canonical approval and corrections against the raw generation. The bundle/sync step always follows that newest reviewed library pointer.

If Spark has a model-execution failure (including quota, availability, or process/no-output failure), the controller may retry only exact Luna once at low reasoning and record both attempts' provenance. Sol, Terra, and every other model are forbidden. If both model attempts fail, add or retain a `henrySourceLink` to a verified HTTPS page containing the complete public-domain chapter commentary, bind it to the consulted Matthew Henry source record, and validate that link as the reading's explicit fallback; the independently researched orientation, historical context, main synthesis, and takeaway continue. Deterministic request, source, checksum, schema, security, repository, review, and publication failures do not retry another model.

## 3. Validate and promote atomically

Compute the commentary hash from the exact Markdown bytes, set the metadata to `in_review` only after primary review, and run:

```sh
npm run validate:sources
npm run validate:private
npm run safety
npm run check
```

Build the private content bundle. Upload versioned content/config/plan/registry files first. Update the single private manifest only after every target exists. Re-read the files from Drive, compare exact hashes/bytes, verify the manifest refers to the new files, and confirm sharing did not broaden. The previous manifest remains the rollback pointer until the final update.

When using the connected Google Drive file-upload tool, treat its MIME choice as transport metadata and trust only exact byte readback. On 2026-08-22, raw JSON uploaded with `application/json` arrived as an empty file; the same bytes uploaded as `text/plain` read back exactly and remained parseable by the Apps Script byte/JSON loader. Never promote the manifest after an empty, transformed, or otherwise mismatched upload, regardless of the reported upload success.

If tracked code/plan metadata changed, commit intentionally, push `main`, publish the code-only Pages artifact, and update the existing token Apps Script backend if required. Never move the immutable USER_ACCESSING production deployment pointer. Never commit private content, ESV wording, source atoms, identifiers, codes, or secrets.

## 4. Reevaluate and report

After exact Drive readback proves the named reading is live, run `npm run study:live-reading-health -- <readingId>`. The exact-reading gate authenticates through the existing bridge, proves the one active prepared reading, fetches only its payload, and applies the reader's production component and Henry-layer validators. Complete the status heartbeat below before rerunning `npm run study:next`. If the evaluator returns another `prepare_publish`, repeat Sections 1–3 for only that new work order. Only when `study:next` returns `none` or `plan_complete` run the full `npm run study:live-health` horizon gate before declaring success. Failure of either the just-published reading gate or final horizon gate requires rollback to the prior manifest. The loop is bounded by the eight-reading horizon and stops immediately on the first generation, review, validation, upload, sharing, readback, or live-health failure. It must never skip a gap or move beyond T+7.

Every scheduled or supervised devotional or Henry publication needs an authenticated status heartbeat after its final reading readback. Refresh the local manifest mirror from exact live bytes, then run the command for the publication type.

```sh
node scripts/prepare-service-status.mjs --after-publication daily <readingId>
node scripts/prepare-service-status.mjs --after-publication review <readingId>
```

Use the first command for a devotional and the second for a Henry publication. The command checks the named reading and measures the current horizon through the existing authenticated bridge. It stages only a manifest candidate. Wait for other publication transactions and leases to finish, fetch the live manifest again, and verify the baseline and restricted sharing. Publish the status-only candidate with the existing Drive update, then require exact manifest bytes and authenticated status readback before closing the work order. If a heartbeat is interrupted, reconcile it against the current manifest without republishing the reading. A verified publication updates the success timestamp even while another reading has a gap. A no-op advances it only after a complete authenticated health measurement with all devotionals prepared.

`study:live-health` combines the public endpoint from tracked `config/pages-pwa-public.json` with Dustin's credential from the existing ignored `private-content/reader-codes.json`; it accepts no credential or token argument. It derives the Detroit current-through-T+7 IDs from authenticated bootstrap, fetches exactly that batch, and applies the reader's own component validator. It exits nonzero for a missing prepared-prefix member, payload, or required component. Its safe JSON report separately includes `currentHorizonHenryLayer` completeness/debt counts and fallback reading IDs only for chapter entries in that same fetched horizon, so a green daily-study horizon cannot conceal a verified-link Henry debt without widening the live fetch; never paste or log the reader-code file, payload, comments, ESV text, source text, or private IDs.

Report every reading/date repaired in order, source categories and limitations, Henry generation/review status, tests/gates, Drive readback, resulting ready-through date, commit, Pages release, and any failure. Do not include private IDs, reader codes, comments, ESV wording, or copyrighted source text.

## 5. Independent one-reading Henry backfill

The separate Henry scheduled task, not the daily T+7 task, inspects and attempts at most one manifest-backed fallback repair:

```sh
npm run mhc:backfill:next
```

The daily study remains ready when a verified full-commentary link is present. Treat a selected Henry action as separate layer debt, not a T+7 failure. The ignored private attempt ledger applies a 24-hour cooldown and prioritizes eligible published chapter debt from the actual Detroit date through the configured preparation horizon (at most T+7), in calendar order; only after that tier clears does it select historical debt by least-recent attempt. The permitted controller remains Spark once, then Luna once at low reasoning only after an eligible Spark model-execution failure; never use Sol, Terra, or another model. If both attempts fail, retain the fallback and prior manifest, record only safe stage/code diagnostics, and let the next independent run rotate.

Native replacement: the quarter-hour Spark automation runs `npm run mhc:native:prepare -- --model gpt-5.3-codex-spark --automation-id <installed-id>`, which first durably binds that Spark/Luna pair to one cooldown-selected reading and exact source/chunk state, then processes only resulting private work items with `prompts/mhc-native-spark-worker-v1.md` and submits each candidate. Ten minutes later Luna uses the same command with exact `gpt-5.6-luna`, its fallback prompt, and `--primary-automation-id <spark-id>`; it consumes that pair instead of rerunning the queue selector, and prepare releases only a recorded eligible Spark model failure or authenticated missed/stale primary lease for the same reading. A deterministic pre-work-item evidence/source failure is stored as a pair block and is never Luna-eligible. Submit never updates a live manifest. Assemble produces a non-generating schema-validated review handoff. Terra review creates an explicitly approved all-assertions-true staged review before `review-apply`; that command commits canonical artifacts and finalizes the reviewed library, but does not attach metadata or publish. A legacy canonical-only review may be safely recovered with `npm run mhc:native:review:finalize -- --reading <readingId>`. Only after finalization may the separate reviewer run `mhc:sync-latest`, metadata/content validation, and manifest-last private publication.

### Henry author gate health

Before dispatch, use the installed `check-henry-author-gates.mjs --check-binding` with the qualified receipt path, its exact file checksum, and the pinned executable. This check reads local bytes only. An executable replacement raises `V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID` and requires qualification through the normal installed path. Continue to supply both receipt bindings to the author launcher and submit its exact command through normal automatic approval review.

Keep the completed shell result with its exit code and output. Run `check-henry-author-gates.mjs --record henry_primary|henry_recovery <terminal-result.json>` to record the actual author outcome and produce a lane heartbeat receipt. Use that receipt with the existing status candidate, fresh manifest comparison, manifest-only update, and exact authenticated readback. A durable handoff is `success`, a completed empty queue is `no_op`, and a named gate failure is `blocked`. The command approval and activation checks alone do not establish a successful author run.

The author gate history keeps `HENRY_AUTHOR_GATE <UTC ISO-8601 time> <activation_pending|approval_denied|verified|blocked CODE>` in the lane's `memory.md`. Use `approval_denied` only for a real automatic review denial and retain its exact reason. The existing manager wake checks the binary binding and alerts immediately on named unresolved technical failures. The 24-hour threshold still applies to activation and approval deferrals. On the installed desktop, the fallback's missed-primary check reads the active desktop scheduler and treats a named unresolved gate as ineligible for catch-up.

The manager runs `check-henry-author-gates.mjs --check-current-binding <runtime-root> <pinned-executable>` against the read-only desktop scheduler database. Both current author prompts must name the same receipt in their binding and launch commands, including the fallback's primary catch-up command. Missing, conflicting, or stale pins raise `V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID`. When the CLI is requalified, update the receipt references in the two author prompts and verify the manager check using the same command.

## 6. One-reading protocol refresh backfill

The daily T+7 task may run this lane after its own horizon is ready; it does not wait for or inspect the independent Henry lane:

```sh
npm run study:protocol-backfill:next
```

Validate the result against `schemas/protocol-backfill-work-order.schema.json`.

- `deferred`: the T+7 horizon is not ready; do not inspect historical work.
- `none`: every already-read manifest-backed study is current under `daily-study-protocol/v1`.
- `refresh_review_publish`: perform one complete primary-reviewed refresh of only the named prior reading, selected most-recent-first. It must preserve the stable reading ID and therefore existing comments/highlights; retain and revalidate the newest reviewed Henry artifact or verified fallback; preserve prior versions; and never store ESV wording. Reconsider the synthesis, sources, citations, and historical-context assessment rather than merely adding version metadata. Upload versioned content and metadata first, update the manifest last, then verify exact Drive bytes and unchanged narrow sharing.

This lane may select one reading only and never alters backend authorization, sharing, comments, highlights, or plan placement.

## 7. Henry backfill handling

Validate the result against `schemas/mhc-backfill-work-order.schema.json`. The queue reads its ignored schema-validated attempt state and selects forward manifest-published chapter debt first, then historical debt; a 24-hour cooldown applies after each attempt. It verifies the checksum-bound private Henry library before reporting one of four actions:

- `none`: no published fallback remains;
- `generate_review_publish`: the artifact is missing, so persist the embedded one-reading ensure request in ignored private storage and invoke `npm run mhc:ensure`;
- `review_attach_publish`: a generated artifact exists but still needs complete atom-by-atom primary review and approval;
- `attach_publish`: a previously approved artifact needs only checksum revalidation, attachment, validation, and atomic private republication.

The Henry lane is independent of daily T+7 failures and gets its own Spark attempt. A backfill failure after the controller has exhausted its narrow Spark→Luna route is a safe deferral: retain the full-source link, leave the library and live manifest unchanged, record a normalized safe failure with `npm run mhc:backfill:record`, and let the next Henry task reevaluate forward priority and cooldowns. A successful generation still requires the same hash-bound review process described above. `npm run mhc:sync-latest` removes the fallback only while attaching the verified reviewed runtime. Upload versioned metadata first and replace the private manifest last. This lane never rewrites the orientation, multi-source synthesis, takeaway, or Scripture reference.

## Failure rules

- A Spark model-execution failure receives one Luna-low attempt; two failed model attempts retain the documented full-source-link fallback. Deterministic request, source, checksum, security, repository, review, and publication failures retain that fallback and report Henry debt without changing daily-study readiness.
- Henry backfill is an independent scheduled lane, processes at most one separate reading per run, retains its working fallback on every failure, and neither waits for nor changes daily T+7 or protocol-refresh work.
- A Drive upload failure leaves the old manifest current.
- A failed `study:live-health` check leaves the manifest current and prevents a success report, even when local evaluator, manifest, and bootstrap membership checks passed.
- Missing local private storage or a dirty checkout stops publication.
- A single work order never generates a second reading. A recovery run may obtain the next work order only after successful exact readback; it never skips a gap, reads comments, calls the ESV API, or weakens a gate.
- If the Mac misses the run, the app's first-gap warning remains the independent alert.
