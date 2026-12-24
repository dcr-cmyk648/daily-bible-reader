#!/usr/bin/env node
// Produces a private candidate only. Publish with fresh pointer comparison and readback.
import fs from "node:fs/promises";
import path from "node:path";
import {exhaustedHenryIncidentReading, preparationHeartbeatPlan, preparationStatusAfterPublication, preparationStatusCandidate} from "./lib/preparation-status.mjs";
import {liveHealthCredentialsFromStores, verifyLiveHorizon, verifyLiveReading} from "./lib/live-horizon-health.mjs";
const args = process.argv.slice(2);
const resolveBlocker = args.at(-1) === "--resolve-blocker";
if (resolveBlocker) args.pop();
const [state, summary = "", action = "", ...flags] = args;
const afterPublication = state === "--after-publication";
const usage = "Usage: node scripts/prepare-service-status.mjs --after-publication daily|review readingId [--carry-heartbeat private-author-receipt.json]... OR running|blocked|approval_required|ready summary action [--heartbeat private-receipt.json [--carry-heartbeat private-author-receipt.json]...] [--resolve-blocker]";
let receiptPath;
const carriedPaths = [];
for (let index = 0; index < flags.length; index += 2) {
  const [flag, file] = [flags[index], flags[index + 1]];
  if (!file || file.startsWith("--")) throw new Error(usage);
  if (flag === "--heartbeat" && !receiptPath && !afterPublication) receiptPath = file;
  else if (flag === "--carry-heartbeat" && carriedPaths.length < 2) carriedPaths.push(file);
  else throw new Error(usage);
}
if ((!afterPublication && !["running", "blocked", "approval_required", "ready"].includes(state)) ||
    (afterPublication && (resolveBlocker || !["daily", "review"].includes(summary) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,159}$/.test(action))) ||
    (!afterPublication && carriedPaths.length && !receiptPath) ||
    [summary, action].some(value => value.length > 240 || /[\u0000-\u001f]/.test(value))) {
  throw new Error(usage);
}
const base = path.resolve("private-content/private-manifest.json");
const manifest = JSON.parse(await fs.readFile(base, "utf8"));
if (afterPublication && !Object.hasOwn(manifest.readings || {}, action)) {
  throw new Error("PREPARATION_PUBLICATION_READBACK_REQUIRED");
}
const readJson = file => fs.readFile(file, "utf8").then(JSON.parse);
const loadCredentials = async () => liveHealthCredentialsFromStores(await readJson("config/pages-pwa-public.json"),
  await readJson("private-content/reader-codes.json"));
const options = {fetchImpl: (url, init) => fetch(url, {...init, signal: AbortSignal.timeout(45000)})};
const heartbeat = receiptPath ? await readJson(receiptPath) : undefined;
if (carriedPaths.length && !afterPublication && !heartbeat) throw new Error("PREPARATION_HEARTBEAT_INVALID");
const carriedHeartbeats = await Promise.all(carriedPaths.map(readJson));
const now = new Date().toISOString();
const {updates, skippedCarriedHeartbeats} = preparationHeartbeatPlan(manifest.preparationStatus, {now, heartbeat, carriedHeartbeats});
const verifiedCarriedPublications = new Map();
let auth;
let verifiedPublication;
for (const [lane, {receipt, carried}] of updates) {
  const incident = exhaustedHenryIncidentReading(manifest.preparationStatus, receipt);
  if (incident && Object.hasOwn(manifest.readings || {}, incident)) {
    auth ??= await loadCredentials();
    const proof = await verifyLiveReading(auth, incident, options);
    if (carried) verifiedCarriedPublications.set(lane, proof);
    else verifiedPublication = proof;
  }
}
if (afterPublication) {
  const [lane, readingId] = [summary, action];
  auth ??= await loadCredentials();
  const named = await verifyLiveReading(auth, readingId, options);
  const health = await verifyLiveHorizon(auth, options);
  manifest.preparationStatus = preparationStatusAfterPublication(manifest.preparationStatus,
    {lane, readingId, named, health, carriedHeartbeats, verifiedCarriedPublications, now: new Date().toISOString()});
} else {
  manifest.preparationStatus = preparationStatusCandidate(manifest.preparationStatus,
    {state, summary, action, heartbeat, carriedHeartbeats, resolveBlocker, verifiedPublication, verifiedCarriedPublications,
      now: new Date().toISOString()});
}
const dir = path.resolve("private-content/automation/staging/service-status");
await fs.mkdir(dir, {recursive: true});
await fs.writeFile(path.join(dir, "manifest-candidate.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(JSON.stringify({state: manifest.preparationStatus.state, candidatePrepared: true, published: false,
  ...(carriedPaths.length ? {skippedCarriedHeartbeats} : {})}));
