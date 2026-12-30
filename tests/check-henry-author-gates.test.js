const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');

const modulePromise = import('../scripts/check-henry-author-gates.mjs');
const started = '2026-01-02T05:00:00.000Z';
const deferred = `HENRY_AUTHOR_GATE ${started} activation_pending`;

test('repeated Henry deferrals keep their first blocked time and latest reason', async () => {
  const { overdueAuthorGate } = await modulePromise;
  const memory = [deferred, 'HENRY_AUTHOR_GATE 2026-01-03T04:05:00Z approval_denied'].join('\r\n');
  assert.equal(overdueAuthorGate(memory, Date.parse('2026-01-03T05:00:00.000Z')), null);
  assert.deepEqual(overdueAuthorGate(memory, Date.parse('2026-01-03T05:00:00.001Z')), {
    since: started, reason: 'approval_denied'
  });
});

test('a verified gate clears the prior waiting time and a later deferral starts a new one', async () => {
  const { overdueAuthorGate } = await modulePromise;
  const verified = `${deferred}\nHENRY_AUTHOR_GATE 2026-01-04T06:00:00.000Z verified`;
  const again = `${verified}\nHENRY_AUTHOR_GATE 2026-01-05T06:00:00.000Z activation_pending`;
  assert.equal(overdueAuthorGate(verified, Date.parse('2026-01-05T08:00:00Z')), null);
  assert.equal(overdueAuthorGate(again, Date.parse('2026-01-06T05:59:59Z')), null);
  assert.deepEqual(overdueAuthorGate(again, Date.parse('2026-01-06T06:00:01Z')), {
    since: '2026-01-05T06:00:00.000Z', reason: 'activation_pending'
  });
});

test('ordinary no-work notes and future timestamps do not change a gate', async () => {
  const { overdueAuthorGate } = await modulePromise;
  const now = Date.parse('2026-01-04T06:00:00Z');
  assert.equal(overdueAuthorGate('No eligible reading. activation_pending is historical.', now), null);
  assert.deepEqual(overdueAuthorGate(`${deferred}\nHENRY_AUTHOR_GATE 2026-01-05T06:00:00Z verified`, now), {
    since: started, reason: 'activation_pending'
  });
});

test('a named receipt failure alerts immediately and blocks fallback catch-up until verified', async () => {
  const { latestAuthorGate, overdueAuthorGate } = await modulePromise;
  const failedAt = '2026-01-04T06:00:00.100Z';
  const code = 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID';
  const memory = [
    'HENRY_AUTHOR_GATE 2026-01-04T06:00:00Z verified',
    `HENRY_AUTHOR_GATE ${failedAt} blocked ${code}`
  ].join('\n');
  const now = Date.parse('2026-01-04T06:00:01Z');
  assert.deepEqual(overdueAuthorGate(memory, now), { since: failedAt, reason: code });
  assert.equal(latestAuthorGate(memory, now), 'blocked');
  const recovered = memory + '\nHENRY_AUTHOR_GATE 2026-01-04T06:00:01Z verified';
  assert.equal(overdueAuthorGate(recovered, now), null);
  assert.equal(latestAuthorGate(recovered, now), 'verified');
});

test('an approval timeout is a deferral and does not overwrite a real denial', async () => {
  const { latestAuthorGate, overdueAuthorGate } = await modulePromise;
  const stamp = '2026-01-04T06:00:00.000Z';
  const timeout = `HENRY_AUTHOR_GATE ${stamp} blocked HENRY_AUTHOR_APPROVAL_TIMEOUT`;
  assert.equal(latestAuthorGate(timeout, Date.parse(stamp)), 'approval_timeout');
  assert.equal(overdueAuthorGate(timeout, Date.parse(stamp)), null);
  assert.deepEqual(overdueAuthorGate(timeout, Date.parse('2026-01-05T06:00:01Z')),
    {since: stamp, reason: 'HENRY_AUTHOR_APPROVAL_TIMEOUT'});
  for (const denial of ['approval_denied', 'blocked HENRY_AUTHOR_APPROVAL_DENIED']) {
    const memory = `HENRY_AUTHOR_GATE ${started} ${denial}\n${timeout}`;
    assert.equal(latestAuthorGate(memory, Date.parse(stamp)), denial.split(' ')[0]);
    assert.deepEqual(overdueAuthorGate(memory, Date.parse(stamp)),
      {since: started, reason: denial.split(' ').at(-1)});
  }
  const verified = timeout + '\nHENRY_AUTHOR_GATE 2026-01-04T07:00:00Z verified';
  assert.equal(latestAuthorGate(verified, Date.parse('2026-01-04T07:00:00Z')), 'verified');
  assert.equal(overdueAuthorGate(verified, Date.parse('2026-01-05T09:00:00Z')), null);
});

test('the manager records the exact latest historical denial and restores the primary catch-up check', async t => {
  const {latestAuthorGate, overdueAuthorGate, readAuthorApproval} = await modulePromise;
  const {checkPrimarySlot} = await import('../scripts/check-henry-primary-slot.mjs');
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'henry-fabricated-legacy-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const homes = path.join(root, '.codex', 'automations');
  const primary = path.join(homes, 'backfill-daily-bible-reader-henry', 'memory.md');
  const fallback = path.join(homes, 'backfill-daily-bible-reader-henry-luna-fallback', 'memory.md');
  const primaryLane = 'henry_primary', fallbackLane = 'henry_recovery';
  const firstDenied = '2026-12-26T06:09:47Z', latestDenied = '2026-12-26T09:05:49Z';
  const fallbackDenied = '2026-12-27T09:45:38Z';
  const oldPrimary = [
    'FABRICATED primary history',
    'HENRY_AUTHOR_GATE 2026-11-23T06:05:00Z activation_pending',
    'HENRY_AUTHOR_GATE 2026-11-23T06:10:00Z approval_denied',
    `HENRY_AUTHOR_GATE ${firstDenied} approval_denied`,
    `HENRY_AUTHOR_GATE ${latestDenied} blocked HENRY_AUTHOR_APPROVAL_DENIED`,
    'FABRICATED prose about the December 26 owner reply.',
    'HENRY_AUTHOR_GATE 2026-12-27T06:05:00Z verified',
    'HENRY_AUTHOR_GATE 2026-12-30T06:05:00Z verified'
  ].join('\r\n') + '\r\n';
  const oldFallback = [
    'FABRICATED fallback history',
    'HENRY_AUTHOR_GATE 2026-12-26T09:45:00Z verified',
    `HENRY_AUTHOR_GATE ${fallbackDenied} approval_denied`,
    'FABRICATED no eligible reading.',
    'HENRY_AUTHOR_GATE 2026-12-30T06:43:13.716Z verified'
  ].join('\n') + '\n';
  for (const [file,memory] of [[primary,oldPrimary],[fallback,oldFallback]]) {
    await mkdir(path.dirname(file), {recursive:true});
    await writeFile(file, memory);
  }
  const clock = '2026-12-30T09:48:00.000Z';
  const now = Date.parse(clock);
  await writeFile(path.join(root, 'fixture.cjs'), `
    require('node:os').homedir = () => process.cwd();
    require('node:module').syncBuiltinESMExports();
    global.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ['${clock}'])); }
      static now() { return ${now}; }
    };
  `);
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['--require', './fixture.cjs',
      path.resolve(__dirname, '../scripts/check-henry-author-gates.mjs'), ...args], {cwd:root,encoding:'utf8'});
    assert.ifError(result.error);
    return {status:result.status, body:JSON.parse(result.stdout)};
  };
  const command = '--record-legacy-owner-decision';
  const reply = 'FABRICATED-Dec26-reply';
  const time = clock => Date.parse(`2026-12-30T${clock}Z`);
  const catchup = gate => checkPrimarySlot({
    now, gate, definition:{status:'ACTIVE',rrule:'FREQ=DAILY;BYHOUR=1,4;BYMINUTE=5;BYSECOND=0',
      last_run_at:time('06:05:00'),next_run_at:Date.parse('2026-12-31T06:05:00Z')},
    runs:[], hasLaunchEvidence:() => false
  });
  const before = run('--read-gates');
  assert.equal(before.status, 0);
  assert.equal(before.body[primaryLane].latestDenialAt, latestDenied);
  assert.equal(before.body[primaryLane].overdue.since, '2026-11-23T06:05:00.000Z');
  assert.equal(catchup(before.body[primaryLane].state), 'primary_gate_unverified');
  assert.equal(before.body[fallbackLane].state, 'approval_denied');
  assert.equal(before.body[fallbackLane].approvalRequired, true);
  for (const [lane,stamp] of [
    ['FABRICATED-wrong-lane',latestDenied], [fallbackLane,latestDenied],
    [primaryLane,'2026-12-26T09:05:49.000Z'], [primaryLane,firstDenied]
  ]) {
    assert.deepEqual(run(command,lane,stamp,'approved',reply), {
      status:1, body:{code:lane.startsWith('FABRICATED') ? 'HENRY_AUTHOR_LANE_INVALID' : 'HENRY_AUTHOR_LEGACY_DENIAL_NOT_LATEST'}
    });
  }
  assert.deepEqual(run(command,primaryLane,latestDenied,'approved',reply+'\n'),
    {status:1,body:{code:'HENRY_AUTHOR_OWNER_DECISION_INVALID'}});
  assert.equal(await readFile(primary,'utf8'), oldPrimary);
  assert.equal(await readFile(fallback,'utf8'), oldFallback);

  const accepted = run(command,primaryLane,latestDenied,'approved',reply);
  assert.equal(accepted.status, 0);
  assert.deepEqual((await readAuthorApproval(root,primaryLane)).approval, accepted.body.receipt.approval);
  assert.equal(accepted.body.receipt.approval.deniedAt, '2026-12-26T09:05:49.000Z');
  const updatedPrimary = await readFile(primary,'utf8');
  assert.equal(updatedPrimary, oldPrimary + `\nHENRY_AUTHOR_GATE ${clock} legacy_owner_approved ${latestDenied} ${reply}\n`);
  const after = run('--read-gates');
  assert.equal(after.status, 0);
  assert.deepEqual(after.body[primaryLane], {state:'verified',approvalRequired:false,overdue:null,latestDenialAt:latestDenied});
  assert.deepEqual(after.body[fallbackLane], before.body[fallbackLane]);
  assert.equal(catchup(after.body[primaryLane].state), 'primary_slot_missed');

  const record = (lane,input,at) => modulePromise.then(({recordProjectAuthorReceipt}) =>
    recordProjectAuthorReceipt(root,lane,input,homes,new Date(at)));
  await assert.rejects(record(primaryLane,{kind:'legacy-decision',legacyStamp:latestDenied,decision:'approved',ownerNote:reply},
    '2026-12-30T09:48:01.000Z'), /HENRY_AUTHOR_LEGACY_DENIAL_ALREADY_RECORDED/);
  assert.equal(await readFile(primary,'utf8'), updatedPrimary);

  const later = updatedPrimary + '\nHENRY_AUTHOR_GATE 2026-12-30T10:00:00Z blocked FABRICATED_NEW_ERROR';
  assert.deepEqual(overdueAuthorGate(later,time('10:00:01')), {
    since:'2026-12-30T10:00:00.000Z',reason:'FABRICATED_NEW_ERROR'
  });
  const again = later + '\nHENRY_AUTHOR_GATE 2026-12-30T11:00:00Z approval_denied\n' +
    'HENRY_AUTHOR_GATE 2026-12-30T12:00:00Z verified';
  assert.equal(latestAuthorGate(again,time('12:00:01')), 'approval_denied');

  const imported = run('--record-legacy-denial',fallbackLane,fallbackDenied);
  assert.equal(imported.status, 0);
  assert.equal(imported.body.receipt.lastErrorCode, 'HENRY_AUTHOR_APPROVAL_DENIED');
  assert.equal(await readFile(fallback,'utf8'), oldFallback);
  await assert.rejects(record(fallbackLane,{kind:'decision',deniedAt:imported.body.receipt.approval.deniedAt,
    decision:'approved',ownerNote:'FABRICATED-fallback-reply'},'2026-12-30T09:48:01.000Z'),
  /HENRY_AUTHOR_OWNER_DECISION_INVALID/);
  await record(fallbackLane,{kind:'legacy-decision',legacyStamp:fallbackDenied,decision:'declined',
    ownerNote:'FABRICATED-fallback-reply'},'2026-12-30T09:48:01.000Z');
  const declined = await readFile(fallback,'utf8');
  assert.ok(declined.startsWith(oldFallback));
  assert.equal(latestAuthorGate(declined,time('09:48:02')), 'owner_declined');
  assert.equal(overdueAuthorGate(declined,time('09:48:02')), null);
});

test('author lane receipts follow the terminal run and retain exact blocker codes', async () => {
  const { authorRunReceipt } = await modulePromise;
  const pipeline = 'mhc-evidence-author/v2';
  const good = { pipeline, action: 'review_handoff', state: 'review_pending', code: null };
  const noOp = { pipeline, action: 'none', state: 'forward_drain_complete' };
  const failure = { pipeline, action: 'none', state: 'blocked', code: 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID' };
  const receipt = (payload, exit_code = 0, lane = 'henry_primary') =>
    authorRunReceipt(lane, { exit_code, output: JSON.stringify(payload) });
  assert.deepEqual(receipt(failure, 1), {
    lane: 'henry_primary', lastOutcome: 'blocked', lastErrorCode: 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID'
  });
  assert.equal(receipt({ ...good, readings: [failure] }).lastOutcome, 'blocked');
  assert.equal(receipt(good, 1).lastOutcome, 'error');
  assert.equal(receipt({ ...good, code: 'unverified text' }).lastOutcome, 'error');
  assert.equal(receipt({ ...noOp, readings: [good, noOp] }).lastOutcome, 'success');
  assert.equal(receipt(noOp).lastOutcome, 'no_op');
  assert.equal(receipt({
    schemaVersion: 'mhc-native-launch-result/v1', code: 'MHC_NATIVE_CHILD_SPAWN_FAILED', spawnErrorCode: 'EPERM'
  }, 1, 'henry_recovery').lastErrorCode, 'MHC_NATIVE_CHILD_SPAWN_FAILED');
  assert.equal(receipt({ schemaVersion: 'henry-author-binding-check/v1', state: 'available', code: null }).lastOutcome, 'error');
  assert.throws(() => authorRunReceipt('henry_primary', { session_id: 123, output: '' }), /HENRY_AUTHOR_TERMINAL_RESULT_REQUIRED/);
});

test('an executable replacement invalidates its old receipt without starting the executable', async t => {
  const { authorBindingError } = await modulePromise;
  const fixture = await mkdtemp(path.join(tmpdir(), 'henry-author-binding-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const executable = path.join(fixture, 'fabricated-cli.txt');
  const receiptPath = path.join(fixture, 'receipt.json');
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const earlier = 'FABRICATED executable bytes';
  const receipt = JSON.stringify({
    schema_version: 'mhc-author-preflight/v1', state: 'available', codexExecutable: executable,
    billingRoute: 'existing ChatGPT login; no API-key fallback', executableSha256: hash(earlier)
  });
  const input = { receiptPath, receiptSha256: hash(receipt), executable };
  await writeFile(executable, earlier);
  await writeFile(receiptPath, receipt);
  assert.equal(await authorBindingError(input), null);
  await writeFile(executable, 'FABRICATED replacement executable bytes');
  assert.equal(await authorBindingError(input), 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID');
  await writeFile(executable, earlier);
  await writeFile(receiptPath, receipt + '\n');
  assert.equal(await authorBindingError(input), 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID');
});

test('the recorder writes the same current UTC time to the heartbeat and gate marker', async t => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'henry-fabricated-record-'));
  t.after(() => rm(fixture, {recursive: true, force: true}));
  const gate = path.join(fixture, '.codex', 'automations', 'backfill-daily-bible-reader-henry');
  await mkdir(gate, {recursive: true});
  await writeFile(path.join(fixture, 'fake-home.cjs'), `require("node:os").homedir = () => process.cwd();
    require("node:module").syncBuiltinESMExports();`);
  await writeFile(path.join(fixture, 'terminal.json'), JSON.stringify({exit_code: 1,
    output: JSON.stringify({schemaVersion: 'mhc-native-launch-result/v1', code: 'FABRICATED_AUTHOR_ERROR'})}));
  const start = Date.now();
  const run = spawnSync(process.execPath, ['--require', './fake-home.cjs',
    path.resolve(__dirname, '../scripts/check-henry-author-gates.mjs'), '--record', 'henry_primary', 'terminal.json'],
  {cwd: fixture, encoding: 'utf8'});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const receipt = JSON.parse(run.stdout);
  assert.equal(receipt.lastOutcome, 'blocked');
  assert.equal(receipt.lastErrorCode, 'FABRICATED_AUTHOR_ERROR');
  const at = Date.parse(receipt.attemptedAt);
  assert.ok(at >= start && at <= Date.now());
  assert.equal(receipt.attemptedAt, new Date(at).toISOString());
  assert.equal((await readFile(path.join(gate, 'memory.md'), 'utf8')).trim(),
    `HENRY_AUTHOR_GATE ${receipt.attemptedAt} blocked FABRICATED_AUTHOR_ERROR`);
});

test('the manager follows agreeing scheduler prompts through a receipt rotation', async t => {
  const { currentAuthorBindingError } = await modulePromise;
  const runtimeRoot = await mkdtemp(path.join(tmpdir(), 'henry-scheduled-binding-'));
  const executable = path.join(runtimeRoot, 'fabricated-codex.exe');
  const schedulerPath = path.join(runtimeRoot, 'scheduler.db');
  const receiptRoot = path.join(runtimeRoot, 'author-preflight', 'receipts');
  await mkdir(receiptRoot, { recursive: true });
  const db = new DatabaseSync(schedulerPath);
  t.after(async () => {
    db.close();
    await rm(runtimeRoot, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE automations (id TEXT PRIMARY KEY, prompt TEXT NOT NULL)');
  const setPrompt = db.prepare('INSERT OR REPLACE INTO automations (id, prompt) VALUES (?, ?)');
  const primary = 'backfill-daily-bible-reader-henry';
  const fallback = 'backfill-daily-bible-reader-henry-luna-fallback';
  const launcher = path.join(runtimeRoot, 'launcher.mjs');
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const failure = 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID';
  const check = () => currentAuthorBindingError({ schedulerPath, runtimeRoot, executable });
  async function qualify(bytes, id) {
    await writeFile(executable, bytes);
    const receipt = JSON.stringify({
      schema_version: 'mhc-author-preflight/v1', state: 'available', codexExecutable: executable,
      billingRoute: 'existing ChatGPT login; no API-key fallback', executableSha256: hash(bytes)
    });
    const file = path.join(receiptRoot, id + '.json');
    await writeFile(file, receipt);
    return { id, file, hash: hash(receipt) };
  }
  const dispatch = (lane, receipt) =>
    `& 'node.exe' '${launcher}' 'author-run' '--lane' '${lane}' '--max-readings' '3' ` +
    `'--codex-executable' '${executable}' '--preflight-receipt' '${receipt.id}' '--preflight-receipt-sha256' '${receipt.hash}'`;
  const guard = receipt =>
    `& 'node.exe' 'check-henry-author-gates.mjs' '--check-binding' '${receipt.file}' '${receipt.hash}' '${executable}'`;
  const archive = 'The following earlier instructions retain their unchanged safety, ownership and scope rules.';
  const earlier = await qualify('FABRICATED CLI 1', 'a'.repeat(64));
  const primaryPrompt = (receipt, checkReceipt = receipt) => [
    guard(checkReceipt), dispatch('spark', receipt), archive, dispatch('spark', earlier)
  ].join('\r\n');
  const fallbackPrompt = (receipt, catchupReceipt = receipt) => [
    dispatch('spark', catchupReceipt), guard(receipt), dispatch('luna', receipt), archive
  ].join('\n');

  setPrompt.run(primary, primaryPrompt(earlier));
  assert.equal(await check(), failure);
  setPrompt.run(fallback, fallbackPrompt(earlier));
  assert.equal(await check(), null);

  const fresh = await qualify('FABRICATED CLI 2', 'b'.repeat(64));
  assert.equal(await check(), failure);
  setPrompt.run(primary, primaryPrompt(fresh));
  assert.equal(await check(), failure);
  setPrompt.run(fallback, fallbackPrompt(fresh, earlier));
  assert.equal(await check(), failure);
  setPrompt.run(fallback, fallbackPrompt(fresh));
  assert.equal(await check(), null);

  setPrompt.run(primary, primaryPrompt(fresh, earlier));
  assert.equal(await check(), failure);
  setPrompt.run(primary, primaryPrompt(fresh).replace(dispatch('spark', fresh), 'Malformed launch'));
  assert.equal(await check(), failure);
});

test('a terminal receipt failure replaces the previous success in the reader heartbeat', async () => {
  const { authorRunReceipt } = await modulePromise;
  const { preparationStatusCandidate } = await import('../scripts/lib/preparation-status.mjs');
  const before = '2026-01-04T05:00:00Z';
  const now = '2026-01-04T06:00:00Z';
  const review = { lastAttemptAt: before, lastOutcome: 'no_op', lastErrorCode: '' };
  const previous = {
    schemaVersion: 'preparation-status/v1', state: 'running', updatedAt: before,
    lanes: { henry_primary: { lastAttemptAt: before, lastOutcome: 'success', lastErrorCode: '' }, review }
  };
  const code = 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID';
  const heartbeat = authorRunReceipt('henry_primary', { exit_code: 1, output: JSON.stringify({
    pipeline: 'mhc-evidence-author/v2', action: 'none', state: 'blocked', code
  }) });
  const result = preparationStatusCandidate(previous, { state: 'blocked', now, heartbeat });
  assert.deepEqual(result.lanes.henry_primary, { lastAttemptAt: now, lastOutcome: 'blocked', lastErrorCode: code });
  assert.deepEqual(result.lanes.review, review);
});
test('terminal Henry receipts identify an exhausted reading and distinguish a clean drain from a wait', async () => {
  const { authorRunReceipt } = await modulePromise;
  const pipeline = 'mhc-evidence-author/v2';
  const wrap = payload => authorRunReceipt('henry_primary', {exit_code: 0, output: JSON.stringify({pipeline, ...payload})});
  const rejected = {state: 'fallback_pending', action: 'none', code: 'V2_CANDIDATE_EXHAUSTED', readingId: 'FABRICATED-READING'};
  assert.equal(wrap({...rejected, readings: [rejected]}).incidentReadingId, rejected.readingId);
  assert.equal(wrap({...rejected, readings: [{...rejected, readingId: 'FABRICATED-OTHER'}]}).incidentReadingId, undefined);
  const drained = {state: 'forward_drain_complete', action: 'none', queue: {forwardDebtCount: 0, awaitingReviewCount: 0}};
  assert.equal(wrap(drained).cleanRun, true);
  assert.equal(wrap({...drained, state: 'no_eligible_reading'}).cleanRun, true);
  assert.equal(wrap({...drained, queue: {...drained.queue, forwardDebtCount: 1}}).cleanRun, undefined);
  assert.equal(wrap({...drained, state: 'awaiting_primary'}).cleanRun, undefined);
});

test('Henry heartbeat retains each source-blocked reading after downstream progress', async () => {
  const {authorRunReceipt} = await modulePromise;
  const pipeline = 'mhc-evidence-author/v2';
  const block = (readingId, code) => ({pipeline, readingId, code, stage:'source', state:'blocked', action:'none'});
  const first = block('FABRICATED-1', 'V2_SOURCE_PACKET_TOO_LARGE');
  const second = block('FABRICATED-2', 'V2_REQUIREMENT_EVIDENCE_MISSING');
  const handoff = {pipeline, readingId:'FABRICATED-3', state:'review_pending', action:'review_handoff'};
  const drained = {pipeline, state:'no_eligible_reading', action:'none'};
  for (const later of [handoff, drained]) {
    const heartbeat = authorRunReceipt('henry_primary', {
      exit_code:1, output:JSON.stringify({...first, readings:[first, second, later]})
    });
    assert.deepEqual(heartbeat, {
      lane:'henry_primary', lastOutcome:'blocked', lastErrorCode:first.code,
      blockedReadings:[{readingId:first.readingId, code:first.code}, {readingId:second.readingId, code:second.code}]
    });
  }
});
