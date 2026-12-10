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
const noWork = new Set(['forward_drain_complete', 'no_eligible_reading', 'awaiting_primary']);

function gateEvents(memory, now) {
  return [...memory.matchAll(marker)]
    .map(([, stamp, state, code]) => ({ at: Date.parse(stamp), state: state ?? 'blocked', reason: code ?? state }))
    .filter(({ at }) => Number.isFinite(at) && at <= now)
    .sort((a, b) => a.at - b.at);
}

export function latestAuthorGate(memory, now) {
  return gateEvents(memory, now).at(-1)?.state;
}

export function overdueAuthorGate(memory, now) {
  const events = gateEvents(memory, now);
  const latest = events.at(-1);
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
  const code = attempts.find(row => typeof row?.code === 'string' && failureCode.test(row.code))?.code;
  if (code) return { lane, lastOutcome: 'blocked', lastErrorCode: code };

  const isHandoff = row => row?.action === 'review_handoff' && row.state === 'review_pending';
  const isNoOp = row => row?.action === 'none' && noWork.has(row.state);
  if (shell.exit_code === 0 && result?.pipeline === 'mhc-evidence-author/v2' &&
      attempts.every(row => row?.code == null && (isHandoff(row) || isNoOp(row)))) {
    return { lane, lastOutcome: attempts.some(isHandoff) ? 'success' : 'no_op', lastErrorCode: '' };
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

async function main() {
  const now = Date.now();
  const automationRoot = path.join(homedir(), '.codex', 'automations');
  const args = process.argv.slice(2);
  if (args[0] === '--check-binding' && args.length === 4) {
    const [, receiptPath, receiptSha256, executable] = args;
    const code = await authorBindingError({ receiptPath, receiptSha256, executable });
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
    await appendFile(path.join(automationRoot, id, 'memory.md'), `\nHENRY_AUTHOR_GATE ${new Date(now).toISOString()} ${state}\n`);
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
