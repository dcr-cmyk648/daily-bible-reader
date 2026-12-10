const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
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
