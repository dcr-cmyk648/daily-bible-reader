#!/usr/bin/env node
// Runs the existing installed Henry author-run (primary or eligible Luna
// fallback), including its ChatGPT model calls, and records its terminal result.
// Submit this exact command through normal escalated automatic approval review.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authorLanes, loadHenryAuthorLaunch, verifyHenryAuthorChecker,
  verifyHenryAuthorRecorder, verifyHenryAuthorRuntime } from './lib/henry-author-launch-config.mjs';
import { assertCanonicalPath } from './lib/mhc-native-paths.mjs';

function run(node, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, args, {cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.once('error', reject);
    child.once('close', (exitCode, signal) => resolve({exitCode, signal,
      stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8')}));
  });
}

const json = value => JSON.stringify(value) + '\n';
const safeCode = /^(?:HENRY_AUTHOR|V2_TRANSPORT)_[A-Z0-9_]+$/;
const terminalOutput = ({stdout, stderr}) => [stdout, stderr].filter(Boolean).join('\n');

function failure(code, launchState, child) {
  return {exit_code: child?.exitCode ?? 1, launchState, ...(child && {child}),
    output: json({schemaVersion: 'mhc-native-launch-result/v1', state: 'blocked', code})};
}

async function launch(config, lane, fixed) {
  let binding;
  try {
    await verifyHenryAuthorRuntime(config,{verifyRelease:fixed});
    const checker = await verifyHenryAuthorChecker(config);
    binding = await run(config.node, [checker, '--check-binding', config.receiptPath, config.receiptSha256, config.executable], config.projectRoot);
  } catch (error) {
    return failure(safeCode.test(error.message) ? error.message : 'HENRY_AUTHOR_BINDING_CHECK_START_FAILED', 'not_started');
  }
  let check;
  try { check = JSON.parse(binding.stdout); } catch { /* Requires a typed binding result. */ }
  if (binding.exitCode !== 0 || check?.schemaVersion !== 'henry-author-binding-check/v1' ||
      check.state !== 'available' || check.code !== null) {
    if (binding.exitCode === 1 && check?.schemaVersion === 'henry-author-binding-check/v1' &&
        check.state === 'blocked' && check.code === 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID') {
      return {exit_code: binding.exitCode, output: terminalOutput(binding), launchState: 'not_started', child: binding};
    }
    return failure('HENRY_AUTHOR_BINDING_CHECK_UNVERIFIED', 'not_started', binding);
  }
  let child;
  try {
    child = await run(config.node, [config.launcher, ...config.argumentsByLane[lane]], config.projectRoot);
  } catch {
    return failure('HENRY_AUTHOR_LAUNCH_START_FAILED', 'uncertain');
  }
  if (!Number.isInteger(child.exitCode)) return failure('HENRY_AUTHOR_LAUNCH_INTERRUPTED', 'uncertain', child);
  if (!child.stdout.trim()) return failure('HENRY_AUTHOR_LAUNCH_RESULT_MISSING', 'uncertain', child);
  return {exit_code: child.exitCode, output: terminalOutput(child), launchState: 'terminal', child};
}

export async function runHenryAuthorLane(bundleRoot, args, {fixed=false}={}) {
  const [lane] = args;
  if (args.length !== 1 || !Object.hasOwn(authorLanes, lane)) {
    return {code: 'HENRY_AUTHOR_LANE_INVALID', launchState: 'not_started'};
  }
  let code = 'HENRY_AUTHOR_LAUNCH_CONFIG_INVALID';
  let launchState = 'not_started';
  let terminalResultPath;
  try {
    const config = await loadHenryAuthorLaunch(bundleRoot);
    if (path.resolve(process.execPath) !== path.resolve(config.node)) throw Error(code);
    code = 'HENRY_AUTHOR_RECORDER_PIN_INVALID';
    const recorder = await verifyHenryAuthorRecorder(config,{fixed});
    if (fixed) {
      const { readAuthorApproval } = await import(pathToFileURL(recorder).href);
      const {approval} = await readAuthorApproval(config.projectRoot,lane);
      if (approval && approval.decision !== 'approved') throw Error('HENRY_AUTHOR_OWNER_DECISION_REQUIRED');
    }
    code = 'HENRY_AUTHOR_RESULT_STORAGE_UNAVAILABLE';
    const statusDir = path.join(config.automationRoot, 'henry-author-status');
    const resultsDir = path.join(config.automationRoot, 'henry-author-launch-results');
    for (const dir of [statusDir, resultsDir]) {
      await assertCanonicalPath(config.automationRoot, dir, {allowMissing: true});
      await mkdir(dir, {recursive: true, mode: 0o700});
      await assertCanonicalPath(config.automationRoot, dir);
    }
    const runDir = await mkdtemp(path.join(resultsDir, lane + '-'));
    const statusFile = await assertCanonicalPath(statusDir, path.join(statusDir, lane + '.json'), {allowMissing: true});
    const terminal = await launch(config, lane, fixed);
    launchState = terminal.launchState;
    const terminalFile = path.join(runDir, 'terminal.json');
    await writeFile(terminalFile, json(terminal), {flag: 'wx', mode: 0o600});
    terminalResultPath = terminalFile;

    code = 'HENRY_AUTHOR_RECORDER_FAILED';
    const recorded = await run(config.node, [recorder, fixed ? '--record-project' : '--record', lane, terminalResultPath], config.projectRoot);
    const parsed = JSON.parse(recorded.stdout);
    const heartbeat = fixed ? parsed.receipt : parsed;
    if (recorded.exitCode !== 0 || heartbeat.lane !== lane ||
        !['success', 'no_op', 'blocked', 'error'].includes(heartbeat.lastOutcome) ||
        !Number.isFinite(Date.parse(heartbeat.attemptedAt)) ||
        !/^(?:[A-Z][A-Z0-9_]{0,79})?$/.test(heartbeat.lastErrorCode)) throw Error(code);
    if (fixed && parsed.receiptPath !== statusFile) throw Error(code);
    if (!fixed) {
      code = 'HENRY_AUTHOR_STATUS_WRITE_FAILED';
      const temporary = path.join(statusDir, '.' + path.basename(runDir) + '.tmp');
      await writeFile(temporary, json(heartbeat), {flag: 'wx', mode: 0o600});
      await rename(temporary, statusFile);
    }
    return {code: heartbeat.lastErrorCode || null, launchState, terminalResultPath, heartbeat};
  } catch (error) {
    return {code: safeCode.test(error.message) ? error.message : code, launchState,
      ...(terminalResultPath && {terminalResultPath})};
  }
}

export async function runFixedHenryCommand(bundleRoot,args) {
  const [command] = args;
  if (!['--check','--record-approval','--record-owner-decision','--refresh-approval'].includes(command)) {
    return runHenryAuthorLane(bundleRoot,args,{fixed:true});
  }
  const config = await loadHenryAuthorLaunch(bundleRoot);
  if (path.resolve(process.execPath) !== path.resolve(config.node)) throw Error('HENRY_AUTHOR_LAUNCH_CONFIG_INVALID');
  const recorder = await verifyHenryAuthorRecorder(config,{fixed:true});
  if (command === '--check') {
    if (args.length !== 1) throw Error('HENRY_AUTHOR_GATE_ARGUMENTS_INVALID');
    await verifyHenryAuthorRuntime(config,{verifyRelease:true});
    const checker = await verifyHenryAuthorChecker(config);
    const {authorBindingError} = await import(pathToFileURL(checker).href);
    return {code:await authorBindingError(config),launchState:'not_started'};
  }
  const result = await run(config.node,[recorder,...args],config.projectRoot)
    .catch(()=>{throw Error('HENRY_AUTHOR_RECORDER_FAILED');});
  const parsed = JSON.parse(result.stdout);
  if (result.exitCode !== 0 || !parsed.receipt) throw Error(parsed.code || 'HENRY_AUTHOR_RECORDER_FAILED');
  return {...parsed,code:null,launchState:'not_started'};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const bundleRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const result = await runHenryAuthorLane(bundleRoot, process.argv.slice(2));
  console.log(json({schemaVersion: 'henry-author-lane-result/v1', ...result}).trimEnd());
  if (result.code) process.exitCode = 1;
}
