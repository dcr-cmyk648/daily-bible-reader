import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const day = 24 * 60 * 60 * 1000;
const authors = {
  henry_primary: ['primary author', 'backfill-daily-bible-reader-henry'],
  henry_recovery: ['Luna fallback', 'backfill-daily-bible-reader-henry-luna-fallback']
};
const marker = /^HENRY_AUTHOR_GATE (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z) (?:(activation_pending|approval_denied|verified)|blocked ([A-Z][A-Z0-9_]{0,79}))\r?$/gm;
const failureCode = /^[A-Z][A-Z0-9_]{0,79}$/;
const sha256 = /^[a-f0-9]{64}$/;
const bindingFailure = 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID';
const approvalTimeout = 'HENRY_AUTHOR_APPROVAL_TIMEOUT';
const approvalDenied = 'HENRY_AUTHOR_APPROVAL_DENIED';
const priorInstructions = 'The following earlier instructions retain their unchanged safety, ownership and scope rules.';
const dispatchCommand = /^& '[^']+' '(?<launcher>[^']+)' 'author-run' '--lane' '(?<lane>spark|luna)' '--max-readings' '\d+' '--codex-executable' '(?<executable>[^']+)' '--preflight-receipt' '(?<id>[a-f0-9]{64})' '--preflight-receipt-sha256' '(?<hash>[a-f0-9]{64})'$/;
const bindingCommand = /^& '[^']+' '[^']+' '--check-binding' '(?<receipt>[^']+)' '(?<hash>[a-f0-9]{64})' '(?<executable>[^']+)'$/;
const noWork = new Set(['forward_drain_complete', 'no_eligible_reading', 'awaiting_primary']);
const completedDrain = new Set(['forward_drain_complete', 'no_eligible_reading']);
const readingIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,159}$/;

function gateEvents(memory, now) {
  return [...memory.matchAll(marker)]
    .map(([, stamp, state, code]) => ({ at: Date.parse(stamp),
      state: code === approvalTimeout ? 'approval_timeout' : state ?? 'blocked', reason: code ?? state }))
    .filter(({ at }) => Number.isFinite(at) && at <= now)
    .sort((a, b) => a.at - b.at);
}

export function latestAuthorGate(memory, now) {
  return currentGate(gateEvents(memory, now))?.state;
}

function currentGate(events) {
  const latest = events.at(-1);
  if (latest?.state !== 'approval_timeout') return latest;
  // A timeout provides no evidence that an existing denial was resolved.
  for (const event of events.slice(0, -1).reverse()) {
    if (event.state === 'verified') break;
    if (event.state === 'approval_denied' || event.reason === approvalDenied) return event;
  }
  return latest;
}

export function overdueAuthorGate(memory, now) {
  const events = gateEvents(memory, now);
  const latest = currentGate(events);
  let since = null;
  for (const { at, state } of events) {
    if (state === 'verified') since = null;
    else since ??= at;
  }
  if (since === null || (latest.state !== 'blocked' && now - since <= day)) return null;
  return { since: new Date(since).toISOString(), reason: latest.reason };
}

export function authorRunReceipt(lane, shell) {
  if (!Object.hasOwn(authors, lane) || !Number.isInteger(shell?.exit_code)) {
    throw new Error('HENRY_AUTHOR_TERMINAL_RESULT_REQUIRED');
  }
  const results = String(shell.output ?? '').split(/\r?\n/).flatMap(line => {
    try {
      const row = JSON.parse(line);
      return row?.pipeline === 'mhc-evidence-author/v2' ||
        ['mhc-native-launch-result/v1', 'henry-author-binding-check/v1'].includes(row?.schemaVersion) ? [row] : [];
    } catch {
      return [];
    }
  });
  const result = results.length === 1 ? results[0] : null;
  const attempts = [result, ...(Array.isArray(result?.readings) ? result.readings : [])];
  const failureResult = attempts.find(row => typeof row?.code === 'string' && failureCode.test(row.code));
  if (failureResult) {
    const receipt = { lane, lastOutcome: 'blocked', lastErrorCode: failureResult.code };
    const blockedReadings = new Map();
    for (const row of attempts) {
      if (row?.state === 'blocked' && row.stage === 'source' &&
          ['V2_SOURCE_PACKET_TOO_LARGE', 'V2_REQUIREMENT_EVIDENCE_MISSING'].includes(row.code) &&
          typeof row.readingId === 'string' && readingIdPattern.test(row.readingId)) {
        blockedReadings.set(row.readingId, {readingId:row.readingId, code:row.code});
      }
    }
    if (blockedReadings.size) receipt.blockedReadings = [...blockedReadings.values()];
    const exhaustedIds = new Set(attempts.filter(row => row?.code === failureResult.code).map(row => row.readingId));
    if (failureResult.code === 'V2_CANDIDATE_EXHAUSTED' && exhaustedIds.size === 1 &&
        typeof failureResult.readingId === 'string' && readingIdPattern.test(failureResult.readingId)) {
      receipt.incidentReadingId = failureResult.readingId;
    }
    return receipt;
  }

  const isHandoff = row => row?.action === 'review_handoff' && row.state === 'review_pending';
  const isNoOp = row => row?.action === 'none' && noWork.has(row.state);
  if (shell.exit_code === 0 && result?.pipeline === 'mhc-evidence-author/v2' &&
      attempts.every(row => row?.code == null && (isHandoff(row) || isNoOp(row)))) {
    const receipt = { lane, lastOutcome: attempts.some(isHandoff) ? 'success' : 'no_op', lastErrorCode: '' };
    const drained = result.queue?.forwardDebtCount === 0 && result.queue.awaitingReviewCount === 0 &&
      attempts.every(row => completedDrain.has(row.state));
    if ((receipt.lastOutcome === 'success' || drained) && !attempts.some(row => row.state === 'awaiting_primary')) {
      receipt.cleanRun = true;
    }
    return receipt;
  }
  const lastErrorCode = shell.exit_code === 0 ? 'HENRY_AUTHOR_RESULT_UNVERIFIED' : 'HENRY_AUTHOR_RUN_FAILED';
  return { lane, lastOutcome: 'error', lastErrorCode };
}

export async function authorBindingError({ receiptPath, receiptSha256, executable }) {
  try {
    if (!sha256.test(receiptSha256) || !path.isAbsolute(executable) ||
        !(await lstat(executable)).isFile() || !(await lstat(receiptPath)).isFile()) return bindingFailure;
    const receiptBytes = await readFile(receiptPath);
    const receipt = JSON.parse(receiptBytes);
    if (createHash('sha256').update(receiptBytes).digest('hex') !== receiptSha256 ||
        receipt.schema_version !== 'mhc-author-preflight/v1' || receipt.state !== 'available' ||
        receipt.billingRoute !== 'existing ChatGPT login; no API-key fallback' ||
        typeof receipt.codexExecutable !== 'string' || path.resolve(receipt.codexExecutable) !== path.resolve(executable) ||
        !sha256.test(receipt.executableSha256)) return bindingFailure;

    const hash = createHash('sha256');
    for await (const chunk of createReadStream(executable)) hash.update(chunk);
    return hash.digest('hex') === receipt.executableSha256 ? null : bindingFailure;
  } catch {
    return bindingFailure;
  }
}

const sameAbsolutePath = (actual, expected) => path.isAbsolute(actual) && path.resolve(actual) === path.resolve(expected);

async function promptBinding(prompt, expectedLanes, runtimeRoot, executable) {
  const allLines = prompt?.split(/\r?\n/) ?? [];
  const boundary = allLines.findIndex(line => line.startsWith(priorInstructions));
  if (boundary < 0) return null;
  // Only the current commands are authoritative. The preserved instructions
  // below this boundary can still contain earlier qualification receipts.
  const lines = allLines.slice(0, boundary);
  const dispatches = lines.filter(line => /^& .* (?:'author-run'|author-run)(?: |$)/.test(line))
    .map(line => line.match(dispatchCommand)?.groups);
  const guards = lines.filter(line => /^& .* (?:'--check-binding'|--check-binding)(?: |$)/.test(line));
  const workdirs = lines.filter(line => line.startsWith('Henry launcher workdir:'));
  const fixedCommands = lines.filter(line => /^& .*run-henry-author-lane\.mjs/.test(line));
  if (workdirs.length || fixedCommands.length) {
    if (workdirs.length !== 1 || fixedCommands.length !== expectedLanes.length || dispatches.length || guards.length) return null;
    const { authorLanes, launchScript, loadHenryAuthorLaunch, verifyHenryAuthorChecker, verifyHenryAuthorRuntime,
      verifyHenryAuthorRecorder } = await import('./lib/henry-author-launch-config.mjs');
    const bundleRoot = workdirs[0].slice('Henry launcher workdir: '.length);
    if (!path.isAbsolute(bundleRoot)) return null;
    const config = await loadHenryAuthorLaunch(path.resolve(bundleRoot));
    const lanes = Object.keys(authorLanes);
    if (!sameAbsolutePath(config.runtimeRoot, runtimeRoot) || !sameAbsolutePath(config.executable, executable) ||
        !fixedCommands.every((command, index) =>
          command === `& '${config.node}' './${launchScript}' '${lanes.find(lane => authorLanes[lane] === expectedLanes[index])}'`)) return null;
    await Promise.all([verifyHenryAuthorChecker(config), verifyHenryAuthorRecorder(config), verifyHenryAuthorRuntime(config)]);
    return { receiptPath: config.receiptPath, receiptSha256: config.receiptSha256, executable, bundleRoot: path.resolve(bundleRoot) };
  }
  const guard = guards.length === 1 && guards[0].match(bindingCommand)?.groups;
  const first = dispatches[0];
  if (!first || !guard || dispatches.length !== expectedLanes.length) return null;
  const launcher = path.join(runtimeRoot, 'launcher.mjs');
  const receiptPath = path.join(runtimeRoot, 'author-preflight', 'receipts', first.id + '.json');
  if (!dispatches.every((command, index) => command?.lane === expectedLanes[index] &&
      command.id === first.id && command.hash === first.hash &&
      sameAbsolutePath(command.launcher, launcher) && sameAbsolutePath(command.executable, executable)) ||
      !sameAbsolutePath(guard.receipt, receiptPath) || guard.hash !== first.hash ||
      !sameAbsolutePath(guard.executable, executable)) return null;
  return { receiptPath, receiptSha256: first.hash, executable };
}

export async function currentAuthorBindingError({ schedulerPath, runtimeRoot, executable }) {
  try {
    if (!path.isAbsolute(runtimeRoot) || !path.isAbsolute(executable)) return bindingFailure;
    const { DatabaseSync } = await import('node:sqlite');
    const scheduler = new DatabaseSync(schedulerPath, { readOnly: true });
    const ids = Object.values(authors).map(([, id]) => id);
    let prompts;
    try {
      prompts = new Map(scheduler.prepare('SELECT id, prompt FROM automations WHERE id IN (?, ?)')
        .all(...ids).map(({ id, prompt }) => [id, prompt]));
    } finally {
      scheduler.close();
    }
    const [primary, fallback] = await Promise.all(ids.map((id, index) =>
      promptBinding(prompts.get(id), index === 0 ? ['spark'] : ['spark', 'luna'], runtimeRoot, executable)));
    if (!primary || !fallback || primary.bundleRoot !== fallback.bundleRoot || primary.receiptPath !== fallback.receiptPath ||
        primary.receiptSha256 !== fallback.receiptSha256) return bindingFailure;
    return authorBindingError(primary);
  } catch {
    return bindingFailure;
  }
}

async function main() {
  const now = Date.now();
  const automationRoot = path.join(homedir(), '.codex', 'automations');
  const args = process.argv.slice(2);
  const pinnedBinding = args[0] === '--check-binding' && args.length === 4;
  const currentBinding = args[0] === '--check-current-binding' && args.length === 3;
  if (pinnedBinding || currentBinding) {
    const [, first, second, third] = args;
    const code = pinnedBinding ? await authorBindingError({
      receiptPath: first, receiptSha256: second, executable: third
    }) : await currentAuthorBindingError({
      schedulerPath: path.join(homedir(), '.codex', 'sqlite', 'codex.db'), runtimeRoot: first, executable: second
    });
    console.log(JSON.stringify({ schemaVersion: 'henry-author-binding-check/v1', state: code ? 'blocked' : 'available', code }));
    if (code) {
      console.error(`STATUS FOR USER: Henry author transport qualification needs attention (${code}).`);
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === '--record' && args.length === 3) {
    const [, lane, shellPath] = args;
    const receipt = authorRunReceipt(lane, JSON.parse(await readFile(shellPath, 'utf8')));
    const [label, id] = authors[lane];
    const state = receipt.lastErrorCode ? `blocked ${receipt.lastErrorCode}` : 'verified';
    receipt.attemptedAt = new Date().toISOString();
    await appendFile(path.join(automationRoot, id, 'memory.md'), `\nHENRY_AUTHOR_GATE ${receipt.attemptedAt} ${state}\n`);
    console.log(JSON.stringify(receipt));
    if (receipt.lastErrorCode) console.error(`STATUS FOR USER: Henry ${label} failed (${receipt.lastErrorCode}).`);
    return;
  }
  if (args.length) throw new Error('HENRY_AUTHOR_GATE_ARGUMENTS_INVALID');

  for (const [label, id] of Object.values(authors)) {
    let memory;
    try {
      memory = await readFile(path.join(automationRoot, id, 'memory.md'), 'utf8');
    } catch (error) {
      console.error(`STATUS FOR USER: Henry ${label} gate history could not be read (${error.code}).`);
      process.exitCode = 1;
      continue;
    }
    const gate = overdueAuthorGate(memory, now);
    if (gate) {
      console.log(`STATUS FOR USER: Henry ${label} has an unresolved gate since ${gate.since} (${gate.reason}).`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
