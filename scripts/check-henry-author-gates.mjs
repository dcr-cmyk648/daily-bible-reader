import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const day = 24 * 60 * 60 * 1000;
const authors = {
  henry_primary: ['primary author', 'backfill-daily-bible-reader-henry'],
  henry_recovery: ['Luna fallback', 'backfill-daily-bible-reader-henry-luna-fallback']
};
const gateStamp = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z`;
const replyRef = '[A-Za-z0-9][A-Za-z0-9._:-]{2,159}';
const replyRefPattern = new RegExp(`^${replyRef}$`);
const gateStampPattern = new RegExp(`^${gateStamp}$`);
const validReplyRef = value => typeof value === 'string' && value === value.trim() && replyRefPattern.test(value);
const marker = new RegExp(String.raw`^HENRY_AUTHOR_GATE (${gateStamp}) (?:(activation_pending|approval_denied|owner_approved|owner_declined|verified)|blocked ([A-Z][A-Z0-9_]{0,79})|legacy_(owner_approved|owner_declined) (${gateStamp}) ${replyRef})\r?$`, 'gm');
const validGateStamp = value => typeof value === 'string' && gateStampPattern.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
const failureCode = /^[A-Z][A-Z0-9_]{0,79}$/;
const sha256 = /^[a-f0-9]{64}$/;
const bindingFailure = 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID';
const approvalTimeout = 'HENRY_AUTHOR_APPROVAL_TIMEOUT';
const approvalDenied = 'HENRY_AUTHOR_APPROVAL_DENIED';
const ownerDeclined = 'HENRY_AUTHOR_OWNER_DECLINED';
const validStamp = value => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const priorInstructions = 'The following earlier instructions retain their unchanged safety, ownership and scope rules.';
const dispatchCommand = /^& '[^']+' '(?<launcher>[^']+)' 'author-run' '--lane' '(?<lane>spark|luna)' '--max-readings' '\d+' '--codex-executable' '(?<executable>[^']+)' '--preflight-receipt' '(?<id>[a-f0-9]{64})' '--preflight-receipt-sha256' '(?<hash>[a-f0-9]{64})'$/;
const bindingCommand = /^& '[^']+' '[^']+' '--check-binding' '(?<receipt>[^']+)' '(?<hash>[a-f0-9]{64})' '(?<executable>[^']+)'$/;
const noWork = new Set(['forward_drain_complete', 'no_eligible_reading', 'awaiting_primary']);
const completedDrain = new Set(['forward_drain_complete', 'no_eligible_reading']);
const readingIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,159}$/;

function gateEvents(memory, now) {
  return [...memory.matchAll(marker)]
    .filter(([, stamp]) => validGateStamp(stamp) && Date.parse(stamp) <= now)
    .map(([, stamp, state, code, legacyDecision, deniedStamp]) => ({stamp, at:Date.parse(stamp), deniedStamp,
      state:code === approvalTimeout ? 'approval_timeout' : state ?? legacyDecision ?? 'blocked',
      reason:code ?? state ?? legacyDecision}))
    .sort((a, b) => a.at - b.at);
}

const isDenial = event => event?.state === 'approval_denied' || event?.reason === approvalDenied;

function gateStatus(memory, now) {
  const events = gateEvents(memory, now);
  const denials = new Map(events.filter(isDenial).map(event => [event.stamp, event]));
  const legacyDecisions = new Map();
  for (const event of events) {
    const denied = denials.get(event.deniedStamp);
    if (denied && denied.at < event.at && !legacyDecisions.has(denied.stamp)) {
      legacyDecisions.set(denied.stamp, event);
    }
  }
  // Apply the recorded legacy decision at its named denial. Later genuine
  // run results still count, and a newer denial starts a new unresolved gate.
  let latest, since = null;
  for (const event of events) {
    if (event.deniedStamp) continue;
    const next = (isDenial(event) ? legacyDecisions.get(event.stamp) : null) ?? event;
    if (next.state === 'owner_approved' || next.state === 'owner_declined') {
      latest = next;
      since = next.state === 'owner_approved' ? null : next.at;
    } else if (isDenial(next) || !(isDenial(latest) || latest?.state === 'owner_declined')) {
      latest = next;
      since = next.state === 'verified' ? null : since ?? next.at;
    }
  }
  const overdue = since !== null && (latest.state === 'blocked' || now - since > day)
    ? {since:new Date(since).toISOString(),reason:latest.reason} : null;
  return {state:latest?.state ?? null, approvalRequired:isDenial(latest), overdue,
    latestDenialAt:events.findLast(isDenial)?.stamp ?? null};
}

export function latestAuthorGate(memory, now) {
  return gateStatus(memory, now).state ?? undefined;
}

export function overdueAuthorGate(memory, now) {
  return gateStatus(memory, now).overdue;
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

async function optionalJson(file) {
  try {
    if (!(await lstat(file)).isFile()) throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
    return JSON.parse(await readFile(file,'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const statusDir = projectRoot => path.join(projectRoot,'private-content','automation','henry-author-status');

export async function readAuthorApproval(projectRoot,lane) {
  if (!Object.hasOwn(authors,lane)) throw Error('HENRY_AUTHOR_LANE_INVALID');
  const { assertCanonicalPath } = await import('./lib/mhc-native-paths.mjs');
  const root = await assertCanonicalPath(projectRoot,path.join(statusDir(projectRoot),'approval-events',lane),{allowMissing:true});
  const names = await readdir(root).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  let approval, legacyStamp, ownerNote;
  for (const name of names.sort()) {
    if (!/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.json$/.test(name)) throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
    const event = await optionalJson(path.join(root,name));
    if (!event || !validStamp(event.attemptedAt) || event.lane !== lane ||
        name !== event.attemptedAt.replaceAll(':','-') + '.json') throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
    if (event.kind === 'denied') {
      approval = {deniedAt:event.attemptedAt};
      legacyStamp = ownerNote = undefined;
    } else if (['legacy-denied','legacy-decision'].includes(event.kind)) {
      if (!validGateStamp(event.legacyStamp) || Date.parse(event.legacyStamp) >= Date.parse(event.attemptedAt) ||
          event.deniedAt !== new Date(event.legacyStamp).toISOString() ||
          (approval && (event.kind === 'legacy-denied' || approval.decision || legacyStamp !== event.legacyStamp))) {
        throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
      }
      legacyStamp = event.legacyStamp;
      approval = {deniedAt:event.deniedAt};
      if (event.kind === 'legacy-decision') {
        if (!['approved','declined'].includes(event.decision) || !validReplyRef(event.ownerNote)) {
          throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
        }
        approval = {...approval,decision:event.decision,decidedAt:event.attemptedAt};
        ownerNote = event.ownerNote;
      }
    } else if (event.kind === 'decision' && !legacyStamp && approval && approval.deniedAt === event.deniedAt &&
      ['approved','declined'].includes(event.decision)) {
      approval = {...approval,decision:event.decision,decidedAt:event.attemptedAt};
    } else if (event.kind !== 'timeout') {
      throw Error('HENRY_AUTHOR_APPROVAL_HISTORY_INVALID');
    }
  }
  return {approval,legacyStamp,ownerNote,lastEventFile:names.at(-1)};
}

export async function recordProjectAuthorReceipt(projectRoot,lane,input,gateRoot,now=new Date()) {
  if (!Object.hasOwn(authors,lane)) throw Error('HENRY_AUTHOR_LANE_INVALID');
  const { assertCanonicalPath } = await import('./lib/mhc-native-paths.mjs');
  const dir = await assertCanonicalPath(projectRoot,statusDir(projectRoot),{allowMissing:true});
  const eventRoot = await assertCanonicalPath(projectRoot,path.join(dir,'approval-events',lane),{allowMissing:true});
  await mkdir(eventRoot,{recursive:true,mode:0o700});
  await assertCanonicalPath(projectRoot,eventRoot);
  const lock = path.join(dir,`.${lane}.lock`);
  await mkdir(lock,{mode:0o700});
  try {
    const {approval:prior,legacyStamp,ownerNote,lastEventFile} = await readAuthorApproval(projectRoot,lane);
    const attemptedAt = now.toISOString(), eventName = attemptedAt.replaceAll(':','-') + '.json';
    const file = await assertCanonicalPath(dir,path.join(dir,`${lane}.json`),{allowMissing:true});
    const previous = await optionalJson(file);
    if ((lastEventFile && lastEventFile >= eventName) || previous?.attemptedAt >= attemptedAt) {
      throw Error('HENRY_AUTHOR_RECEIPT_TIME_NOT_NEWER');
    }
    const memoryFile = path.join(gateRoot,authors[lane][1],'memory.md');
    let approval = prior, event, gate, receipt, gateTime = attemptedAt;
    if (input.kind === 'terminal') {
      receipt = authorRunReceipt(lane,input.shell);
      // These codes come from the approval-review recorder, never child output.
      if ([approvalDenied,approvalTimeout,ownerDeclined].includes(receipt.lastErrorCode)) {
        receipt = {lane,lastOutcome:'error',lastErrorCode:'HENRY_AUTHOR_RESULT_UNVERIFIED'};
      }
      gate = receipt.lastErrorCode ? `blocked ${receipt.lastErrorCode}` : 'verified';
    } else if (input.kind === 'denied' || input.kind === 'timeout') {
      if (input.kind === 'denied' && prior && prior.decision !== 'approved') throw Error('HENRY_AUTHOR_OWNER_DECISION_REQUIRED');
      const denied = input.kind === 'denied';
      if (denied) approval = {deniedAt:attemptedAt};
      receipt = {lane,lastOutcome:'blocked',lastErrorCode:denied ? approvalDenied : approvalTimeout};
      gate = `blocked ${receipt.lastErrorCode}`;
      event = {kind:input.kind,lane,attemptedAt};
    } else if (input.kind === 'legacy-denied' || input.kind === 'legacy-decision') {
      const memory = await readFile(memoryFile,'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      const events = gateEvents(memory, Infinity);
      const denials = events.filter(isDenial);
      const latestDenial = denials.at(-1);
      if (!latestDenial || latestDenial.stamp !== input.legacyStamp || latestDenial.at >= now.getTime() ||
          denials.filter(event => event.at === latestDenial.at).length !== 1) {
        throw Error('HENRY_AUTHOR_LEGACY_DENIAL_NOT_LATEST');
      }
      const decision = input.kind === 'legacy-decision';
      if (events.some(event => event.deniedStamp === input.legacyStamp) ||
          (prior && (!decision || prior.decision || legacyStamp !== input.legacyStamp))) {
        throw Error('HENRY_AUTHOR_LEGACY_DENIAL_ALREADY_RECORDED');
      }
      const deniedAt = new Date(latestDenial.at).toISOString();
      approval = {deniedAt};
      event = {kind:input.kind,lane,attemptedAt,deniedAt,legacyStamp:input.legacyStamp};
      receipt = {lane,lastOutcome:'blocked',lastErrorCode:approvalDenied};
      if (decision) {
        if (!['approved','declined'].includes(input.decision) || !validReplyRef(input.ownerNote)) {
          throw Error('HENRY_AUTHOR_OWNER_DECISION_INVALID');
        }
        approval = {...approval,decision:input.decision,decidedAt:attemptedAt};
        event = {...event,decision:input.decision,ownerNote:input.ownerNote};
        const approved = input.decision === 'approved';
        receipt = {lane,lastOutcome:approved ? 'running' : 'blocked',lastErrorCode:approved ? '' : ownerDeclined};
        gate = `legacy_owner_${input.decision} ${input.legacyStamp} ${input.ownerNote}`;
      }
    } else if (input.kind === 'decision') {
      if (legacyStamp || !prior || prior.deniedAt !== input.deniedAt || prior.decision === 'approved' ||
          !['approved','declined'].includes(input.decision) || prior.decision === input.decision ||
          !validReplyRef(input.ownerNote)) throw Error('HENRY_AUTHOR_OWNER_DECISION_INVALID');
      approval = {...prior,decision:input.decision,decidedAt:attemptedAt};
      const approved = input.decision === 'approved';
      receipt = {lane,lastOutcome:approved ? 'running' : 'blocked',lastErrorCode:approved ? '' : ownerDeclined};
      gate = approved ? 'owner_approved' : 'owner_declined';
      event = {kind:'decision',lane,attemptedAt,deniedAt:input.deniedAt,decision:input.decision,ownerNote:input.ownerNote};
    } else if (input.kind === 'refresh' && prior) {
      const code = prior.decision === 'approved' ? '' : prior.decision === 'declined' ? ownerDeclined : approvalDenied;
      receipt = {lane,lastOutcome:code ? 'blocked' : 'running',lastErrorCode:code};
      if (legacyStamp) {
        const memory = await readFile(memoryFile,'utf8');
        if (prior.decision && !gateEvents(memory, now.getTime()).some(event => event.deniedStamp === legacyStamp)) {
          gate = `legacy_owner_${prior.decision} ${legacyStamp} ${ownerNote}`;
          gateTime = prior.decidedAt;
        }
      } else {
        gate = prior.decision ? `owner_${prior.decision}` : `blocked ${approvalDenied}`;
      }
    } else {
      throw Error('HENRY_AUTHOR_GATE_ARGUMENTS_INVALID');
    }
    if (approval) receipt.approval = approval;
    receipt.attemptedAt = attemptedAt;
    if (event) {
      const stagedEvent = path.join(lock,'approval.json');
      await writeFile(stagedEvent,JSON.stringify(event)+'\n',{flag:'wx',mode:0o600});
      await rename(stagedEvent,path.join(eventRoot,eventName));
    }
    const stagedReceipt = path.join(lock,'receipt.json');
    await writeFile(stagedReceipt,JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
    await rename(stagedReceipt,file);
    if (gate) await appendFile(memoryFile,`\nHENRY_AUTHOR_GATE ${gateTime} ${gate}\n`);
    return {receipt,receiptPath:file};
  } finally {
    // Only files created by this invocation can exist under its lane lock.
    for (const name of ['approval.json','receipt.json']) {
      await unlink(path.join(lock,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
    }
    await rmdir(lock);
  }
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

async function promptBinding(prompt, expectedLanes, runtimeRoot, executable, projectRoot, fixedInstalled) {
  const allLines = prompt?.split(/\r?\n/) ?? [];
  const boundary = allLines.findIndex(line => line.startsWith(priorInstructions));
  if (boundary < 0) return null;
  // Only the current commands are authoritative. The preserved instructions
  // below this boundary can still contain earlier qualification receipts.
  const lines = allLines.slice(0, boundary);
  const projectWorkdirs = lines.filter(line=>line.startsWith('Henry launcher project root:'));
  const fixedEntryCommands = lines.filter(line=>/^& .* 'henry_(?:primary|recovery)'$/.test(line) && !line.includes('run-henry-author-lane.mjs'));
  if (projectWorkdirs.length || fixedInstalled || fixedEntryCommands.length) {
    const {fixedEntry,fixedWorkdir,loadFixedAuthorBundle} = await import('./henry-author.mjs');
    if (projectWorkdirs.length !== 1 || !sameAbsolutePath(projectWorkdirs[0].slice(fixedWorkdir.length).trim(),projectRoot)) {
      throw Error('HENRY_AUTHOR_LAUNCH_PATH_INVALID');
    }
    const {bundleRoot} = await loadFixedAuthorBundle(projectRoot,{monitor:true});
    const {authorLanes,loadHenryAuthorLaunch,verifyHenryAuthorChecker,verifyHenryAuthorRecorder,verifyHenryAuthorRuntime} =
      await import('./lib/henry-author-launch-config.mjs');
    const config = await loadHenryAuthorLaunch(bundleRoot);
    if (!sameAbsolutePath(config.runtimeRoot,runtimeRoot) || !sameAbsolutePath(config.executable,executable)) return null;
    const lanes = Object.keys(authorLanes);
    if (lines.some(line=>/^& .* (?:author-run|'author-run'|--check-binding|'--check-binding')(?: |$)/.test(line)) ||
        lines.some(line=>line.startsWith('Henry launcher workdir:') || /^& .*run-henry-author-lane\.mjs/.test(line)) ||
        fixedEntryCommands.length !== expectedLanes.length || !fixedEntryCommands.every((command,index)=>
          command === `& '${config.node}' './${fixedEntry}' '${lanes.find(lane=>authorLanes[lane]===expectedLanes[index])}'`)) {
      throw Error('HENRY_AUTHOR_LAUNCH_PATH_INVALID');
    }
    await Promise.all([verifyHenryAuthorChecker(config),verifyHenryAuthorRecorder(config,{fixed:true}),
      verifyHenryAuthorRuntime(config,{verifyRelease:true})]);
    return {receiptPath:config.receiptPath,receiptSha256:config.receiptSha256,executable,bundleRoot};
  }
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
  let fixedInstalled = false;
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
    const projectRoot = path.resolve(runtimeRoot,'../../..');
    fixedInstalled = await lstat(path.join(projectRoot,'private-content','automation','henry-author-launch','current.json'))
      .then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
    const [primary, fallback] = await Promise.all(ids.map((id, index) =>
      promptBinding(prompts.get(id), index === 0 ? ['spark'] : ['spark', 'luna'], runtimeRoot, executable,projectRoot,fixedInstalled)));
    if (!primary || !fallback || primary.bundleRoot !== fallback.bundleRoot || primary.receiptPath !== fallback.receiptPath ||
        primary.receiptSha256 !== fallback.receiptSha256) return bindingFailure;
    return authorBindingError(primary);
  } catch (error) {
    return (fixedInstalled || error.message==='HENRY_AUTHOR_LAUNCH_PIN_INVALID' || error.message==='HENRY_AUTHOR_LAUNCH_PATH_INVALID') &&
      /^HENRY_AUTHOR_(?:LAUNCH|RUNTIME|BINDING_CHECKER|RECORDER)_[A-Z0-9_]+$/.test(error.message) ? error.message : bindingFailure;
  }
}

async function main() {
  const now = Date.now();
  const codexHome = process.env.HENRY_CODEX_HOME ?? path.join(homedir(), '.codex');
  if (!path.isAbsolute(codexHome)) throw Error('HENRY_AUTHOR_GATE_ARGUMENTS_INVALID');
  const automationRoot = path.join(codexHome, 'automations');
  const args = process.argv.slice(2);
  const pinnedBinding = args[0] === '--check-binding' && args.length === 4;
  const currentBinding = args[0] === '--check-current-binding' && args.length === 3;
  if (pinnedBinding || currentBinding) {
    const [, first, second, third] = args;
    const code = pinnedBinding ? await authorBindingError({
      receiptPath: first, receiptSha256: second, executable: third
    }) : await currentAuthorBindingError({
      schedulerPath: path.join(codexHome, 'sqlite', 'codex.db'), runtimeRoot: first, executable: second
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
  if (args[0] === '--record-project' && args.length === 3 ||
      args[0] === '--record-approval' && args.length === 3 ||
      args[0] === '--refresh-approval' && args.length === 2 ||
      args[0] === '--record-owner-decision' && args.length === 5) {
    const [command,lane,first,second,third] = args;
    const input = command === '--record-project' ? {kind:'terminal',shell:JSON.parse(await readFile(first,'utf8'))} :
      command === '--record-approval' ? {kind:first} : command === '--refresh-approval' ? {kind:'refresh'} :
        {kind:'decision',deniedAt:first,decision:second,ownerNote:third};
    if (command === '--record-approval' && !['denied','timeout'].includes(first)) throw Error('HENRY_AUTHOR_GATE_ARGUMENTS_INVALID');
    const result = await recordProjectAuthorReceipt(process.cwd(),lane,input,automationRoot);
    console.log(JSON.stringify(result));
    return;
  }
  // The manager uses the pinned monitor directly during the paused cutover.
  // The scheduled fixed entry has no dispatch for these historical commands.
  if (args[0] === '--record-legacy-denial' && args.length === 3 ||
      args[0] === '--record-legacy-owner-decision' && args.length === 5) {
    const [command,lane,legacyStamp,decision,ownerNote] = args;
    const input = command === '--record-legacy-denial' ? {kind:'legacy-denied',legacyStamp} :
      {kind:'legacy-decision',legacyStamp,decision,ownerNote};
    console.log(JSON.stringify(await recordProjectAuthorReceipt(process.cwd(),lane,input,automationRoot)));
    return;
  }
  if (args[0] === '--read-gates' && args.length === 1) {
    const lanes = await Promise.all(Object.entries(authors).map(async ([lane,[,id]]) => {
      const memory = await readFile(path.join(automationRoot,id,'memory.md'),'utf8');
      return [lane,gateStatus(memory, now)];
    }));
    console.log(JSON.stringify(Object.fromEntries(lanes)));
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {await main();}
  catch (error) {
    console.log(JSON.stringify({code: /^HENRY_AUTHOR_[A-Z0-9_]+$/.test(error.message)
      ? error.message : 'HENRY_AUTHOR_RECORDER_FAILED'}));
    process.exitCode = 1;
  }
}
