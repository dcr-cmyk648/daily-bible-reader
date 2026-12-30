import core from "../../app/shared/server-core.js";
import {serviceBufferReport} from "./service-buffer.mjs";

export const PREPARATION_LANES = ["daily", "henry_primary", "henry_recovery", "review"];
const PUBLICATION_LANES = ["daily", "review"];
const HENRY_LANES = ["henry_primary", "henry_recovery"];
const CANDIDATE_EXHAUSTED = "V2_CANDIDATE_EXHAUSTED";
const readingIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,159}$/;
const attemptTimePattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const denialCode = 'HENRY_AUTHOR_APPROVAL_DENIED';
const approvalSummary = 'A Henry author run was denied by automatic approval review.';
const approvalAction = 'Open BibleApp Manager in Codex to record the owner’s decision.';

function cleanAuthorApproval(value, latest) {
  const utc = stamp => typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) &&
    new Date(stamp).toISOString() === stamp && Date.parse(stamp) <= Date.parse(latest);
  if (!value || !utc(value.deniedAt)) return null;
  if (!Object.hasOwn(value, 'decision') && !Object.hasOwn(value, 'decidedAt')) return {deniedAt:value.deniedAt};
  if (!['approved','declined'].includes(value.decision) || !utc(value.decidedAt) || value.decidedAt <= value.deniedAt) return null;
  return {deniedAt:value.deniedAt,decision:value.decision,decidedAt:value.decidedAt};
}

function validReadingId(value) {
  return typeof value === "string" && readingIdPattern.test(value);
}

export function exhaustedHenryIncidentReading(previous, receipt) {
  if (!receipt || !HENRY_LANES.includes(receipt.lane) || !["success", "no_op"].includes(receipt.lastOutcome) ||
      receipt.lastErrorCode || receipt.cleanRun !== true) return;
  const prior = previous?.lanes?.[receipt.lane];
  if (prior?.lastOutcome === "blocked" && prior.lastErrorCode === CANDIDATE_EXHAUSTED &&
      validReadingId(prior.incidentReadingId)) return prior.incidentReadingId;
}

function latestSuccess(now, ...dates) {
  return dates.filter(date => typeof date === "string" && date.length <= 40 &&
    Number.isFinite(Date.parse(date)) && Date.parse(date) <= Date.parse(now))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

export function preparationHeartbeatPlan(previous, {now, heartbeat, carriedHeartbeats = []}) {
  const clean = core.preparationServiceStatus({preparationStatus: previous}, {authorId: "dustin"}) || {};
  const updates = new Map();
  const skippedCarriedHeartbeats = [];
  const seen = new Set();
  const invalid = () => new Error("PREPARATION_HEARTBEAT_INVALID");
  if (!Array.isArray(carriedHeartbeats)) throw invalid();
  const receipts = heartbeat ? [heartbeat, ...carriedHeartbeats] : carriedHeartbeats;
  for (const [index, receipt] of receipts.entries()) {
    const carried = !heartbeat || index > 0;
    if (!PREPARATION_LANES.includes(receipt?.lane) ||
        !["running", "success", "no_op", "blocked", "error"].includes(receipt.lastOutcome) ||
        (receipt.lastErrorCode && !/^[A-Z][A-Z0-9_]{0,79}$/.test(receipt.lastErrorCode)) ||
        seen.has(receipt.lane) ||
        (carried && (!HENRY_LANES.includes(receipt.lane) || !Object.hasOwn(receipt, "attemptedAt") ||
          Object.hasOwn(receipt, "buffer")))) throw invalid();
    seen.add(receipt.lane);
    let attemptedAt = now;
    if (Object.hasOwn(receipt, "attemptedAt")) {
      attemptedAt = receipt.attemptedAt;
      const match = typeof attemptedAt === "string" && attemptTimePattern.exec(attemptedAt);
      if (!match) throw invalid();
      const time = Date.parse(attemptedAt);
      const calendarTime = new Date(match[1] + "Z");
      if (!Number.isFinite(time) || time > Date.parse(now) ||
          !Number.isFinite(calendarTime.getTime()) || calendarTime.toISOString().slice(0, 19) !== match[1]) {
        throw invalid();
      }
      if (Object.hasOwn(receipt,"approval") &&
          (!HENRY_LANES.includes(receipt.lane) || !cleanAuthorApproval(receipt.approval,attemptedAt))) throw invalid();
      const priorTime = Date.parse(clean.lanes?.[receipt.lane]?.lastAttemptAt);
      if (time < priorTime || (carried && time === priorTime)) {
        if (carried) skippedCarriedHeartbeats.push({lane: receipt.lane, reason: "not_newer"});
        continue;
      }
    } else if (Object.hasOwn(receipt,"approval")) throw invalid();
    updates.set(receipt.lane, {receipt, attemptedAt, carried});
  }
  return {updates, skippedCarriedHeartbeats};
}

// A heartbeat is staged even for no-op/failed runs. Publication still requires
// a fresh live manifest comparison and exact readback by the existing publisher.
export function preparationStatusCandidate(previous, options = {}) {
  const now = options.now || new Date().toISOString();
  if (!["running", "blocked", "approval_required", "ready"].includes(options.state) ||
      !Number.isFinite(Date.parse(now))) throw new Error("PREPARATION_STATUS_INVALID");
  const clean = core.preparationServiceStatus({preparationStatus: previous}, {authorId: "dustin"}) || {};
  const {updates} = preparationHeartbeatPlan(previous, {...options, now});
  const invocation = options.heartbeat && updates.get(options.heartbeat.lane);
  const staleInvocation = options.heartbeat && !invocation;
  const state = staleInvocation ? clean.state : options.state;
  const value = {...clean, schemaVersion: "preparation-status/v1", state,
    updatedAt: staleInvocation && !updates.size ? clean.updatedAt : now};
  const approvals = {};
  for (const lane of HENRY_LANES) {
    const prior = cleanAuthorApproval(previous?.henryAuthorApprovals?.[lane],now);
    const update = updates.get(lane);
    const current = cleanAuthorApproval(update?.receipt.approval,update?.attemptedAt);
    const newer = current && (!prior || current.deniedAt > prior.deniedAt ||
      current.deniedAt === prior.deniedAt && current.decidedAt && (!prior.decidedAt || current.decidedAt > prior.decidedAt));
    if (newer || prior) approvals[lane] = newer ? current : prior;
  }
  const unresolvedApproval = Object.values(approvals).some(row=>!row.decision);
  const priorHenryApproval = HENRY_LANES.some(lane=>{
    const row = cleanAuthorApproval(previous?.henryAuthorApprovals?.[lane],now);
    return row && !row.decision;
  });
  for (const field of ["summary", "action"]) {
    const text = (staleInvocation ? clean[field] : options[field] ?? clean[field]) ?? "";
    if (typeof text !== "string" || text.length > 240 || /[\u0000-\u001f]/.test(text)) throw new Error("PREPARATION_STATUS_INVALID");
    value[field] = text;
  }
  let resolvedIncident = false;
  for (const [lane, {receipt, attemptedAt, carried}] of updates) {
    if (!value.lastRunAt || Date.parse(attemptedAt) >= Date.parse(value.lastRunAt)) value.lastRunAt = attemptedAt;
    const priorLane = clean.lanes?.[lane];
    const lastBlocked = priorLane && ["blocked", "error"].includes(priorLane.lastOutcome);
    const exhausted = HENRY_LANES.includes(lane) && priorLane?.lastErrorCode === CANDIDATE_EXHAUSTED;
    const incidentReadingId = exhaustedHenryIncidentReading(previous, receipt);
    const named = carried ? options.verifiedCarriedPublications?.get(lane) : options.verifiedPublication;
    const resolved = Boolean(incidentReadingId && named?.readingId === incidentReadingId &&
      named.status === "ready" && named.henryLayerStatus === "complete");
    const resolvedDenial = priorLane?.lastErrorCode === denialCode &&
      receipt.approval?.deniedAt === approvals[lane]?.deniedAt && approvals[lane]?.decision === 'approved';
    const retainBlock = !resolvedDenial && lastBlocked && (["running", "no_op"].includes(receipt.lastOutcome) ||
      exhausted && receipt.lastOutcome === "success") && !resolved;
    resolvedIncident ||= resolved;
    value.lanes = {...value.lanes, [lane]: retainBlock ? {...priorLane, lastAttemptAt: attemptedAt} : {
      lastAttemptAt: attemptedAt, lastOutcome: receipt.lastOutcome, lastErrorCode: receipt.lastErrorCode || ""
    }};
    if (receipt.buffer) value.buffer = receipt.buffer;
  }
  if (resolvedIncident && clean.state === "blocked") {
    value.summary = "The study behind the Henry author failure was published and the lane has recovered.";
    value.action = "";
  }
  const unresolvedLanes = Object.values(value.lanes || {}).some(row => ["blocked", "error"].includes(row.lastOutcome));
  const legacyBlock = ["blocked", "approval_required"].includes(clean.state) && !Object.keys(clean.lanes || {}).length;
  if (legacyBlock || clean.blockerRequiresResolution) value.blockerRequiresResolution = staleInvocation || !options.resolveBlocker;
  if (["running", "ready"].includes(state) && (unresolvedLanes || value.blockerRequiresResolution)) {
    value.state = clean.state === "approval_required" && (!priorHenryApproval || value.blockerRequiresResolution)
      ? "approval_required" : "blocked";
    const keepPriorHeadline = ["blocked", "approval_required"].includes(clean.state) &&
      (!resolvedIncident || value.blockerRequiresResolution || clean.state === "approval_required") &&
      (!priorHenryApproval || value.blockerRequiresResolution);
    value.summary = keepPriorHeadline && clean.summary || "A preparation lane has an unresolved failure.";
    value.action = keepPriorHeadline && clean.action || "";
  }
  if (unresolvedApproval) {
    value.state = "approval_required";
    value.summary = approvalSummary;
    value.action = approvalAction;
  } else if (priorHenryApproval && !value.blockerRequiresResolution && value.state === "approval_required") {
    value.state = unresolvedLanes ? "blocked" : "running";
    value.summary = unresolvedLanes ? "A preparation lane has an unresolved failure." : "The Henry author decision was recorded.";
    value.action = "";
  }
  const result = core.preparationServiceStatus({preparationStatus: value}, {authorId: "dustin"});
  // Private merge state: the reader receives the existing sanitized headline only.
  if (Object.keys(approvals).length) result.henryAuthorApprovals = approvals;
  const receipt = invocation?.receipt;
  if (receipt?.buffer && !result.buffer) throw new Error("PREPARATION_BUFFER_INVALID");
  if (!staleInvocation && state === "ready" && (!result.buffer?.measurementComplete || result.buffer.status !== "ready")) {
    throw new Error("PREPARATION_READY_REQUIRES_COMPLETE_BUFFER");
  }
  const verifiedHealth = receipt?.buffer && result.buffer?.measurementComplete &&
    result.buffer.targetReadings > 0 && result.buffer.devotionalGaps.length === 0;
  const successAt = receipt && (receipt.lastOutcome === "success" && PUBLICATION_LANES.includes(receipt.lane) ||
    verifiedHealth && ["success", "no_op"].includes(receipt.lastOutcome)) ? invocation.attemptedAt : null;
  // Keep recorded lane successes even when the deployed backend omits those
  // nested timestamps from its reader-facing status projection.
  for (const [lane, row] of Object.entries(result.lanes || {})) {
    const lastSuccessAt = latestSuccess(now, previous?.lanes?.[lane]?.lastSuccessAt,
      receipt?.lane === lane ? successAt : null);
    if (lastSuccessAt) row.lastSuccessAt = lastSuccessAt;
    if (HENRY_LANES.includes(lane) && row.lastOutcome === "blocked" && row.lastErrorCode === CANDIDATE_EXHAUSTED) {
      // The reader projection deliberately omits this private reconciliation field.
      const update = updates.get(lane)?.receipt;
      const readingId = update?.lastOutcome === "blocked" ? update.incidentReadingId : previous?.lanes?.[lane]?.incidentReadingId;
      if (validReadingId(readingId)) row.incidentReadingId = readingId;
    }
  }
  const lastSuccessAt = latestSuccess(now, result.lastSuccessAt,
    ...PUBLICATION_LANES.map(lane => result.lanes?.[lane]?.lastSuccessAt), successAt);
  if (lastSuccessAt) result.lastSuccessAt = lastSuccessAt;
  return result;
}

export function preparationStatusAfterPublication(previous, {lane, readingId, named, health, now,
  carriedHeartbeats, verifiedCarriedPublications}) {
  const buffer = serviceBufferReport(health);
  if (!PUBLICATION_LANES.includes(lane) || named?.status !== "ready" || named.readingId !== readingId ||
      (lane === "review" && named.henryLayerStatus !== "complete") || !buffer.measurementComplete) {
    throw new Error("PREPARATION_PUBLICATION_READBACK_REQUIRED");
  }
  return preparationStatusCandidate(previous, {
    state: buffer.status === "ready" ? "ready" : "running", now, carriedHeartbeats, verifiedCarriedPublications,
    summary: "Latest publication and current study window verified.", action: "",
    heartbeat: {lane, lastOutcome: "success", lastErrorCode: "", buffer}
  });
}
