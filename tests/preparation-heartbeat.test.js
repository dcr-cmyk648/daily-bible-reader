const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const os = require("node:os");
const {spawnSync} = require("node:child_process");
const app = require("../app/frontend/app.js");
const core = require("../app/shared/server-core.js");
const {preparationFixture} = require("./helpers/preparation-fixture.js");
const modules = Promise.all([import("../scripts/lib/service-buffer.mjs"), import("../scripts/lib/preparation-status.mjs")]);

async function scenario(day, devotionalCount, completeCount, lastRunAt, month = "10") {
  const {entries, payload, fallback} = preparationFixture();
  const start = month === "10" ? day - 6 : 0;
  const horizon = entries.slice(start, start + 8);
  const effectiveDate = `2026-${month}-${String(day).padStart(2, "0")}`;
  const health = {status: devotionalCount === 8 ? "ready" : "not_ready", effectiveDate,
    readingIds: horizon.map(e => e.readingId), target: 8,
    missingPreparedReadingIds: horizon.slice(devotionalCount).map(e => e.readingId),
    currentHorizonHenryLayer: {status: completeCount === 8 ? "complete" : "debt",
      fallbackReadingIds: horizon.slice(completeCount, devotionalCount).map(e => e.readingId),
      unavailableReadingIds: horizon.slice(devotionalCount).map(e => e.readingId)}};
  const [{serviceBufferReport}] = await modules;
  const service = {schemaVersion: "preparation-status/v1", state: "ready", updatedAt: lastRunAt,
    lastRunAt, lastSuccessAt: lastRunAt, buffer: serviceBufferReport(health),
    summary: "FABRICATED private operational detail", action: "FABRICATED owner action",
    lanes: {henry_primary: {lastAttemptAt: lastRunAt, lastOutcome: "success", lastErrorCode: ""}}};
  const preparedIds = new Set(horizon.slice(0, devotionalCount).map(e => e.readingId));
  const payloads = new Map(horizon.slice(0, devotionalCount).map((e, i) => [e.readingId, i < completeCount ? payload(e) : fallback(e)]));
  const input = {entries, schedule: {status: "active", calendarDayIndex: start + 1}, preparedIds, payloads,
    service: core.preparationServiceStatus({preparationStatus: service}, {authorId: "dustin"}), now: Date.parse(`${effectiveDate}T16:00:00Z`)};
  return {input, readiness: app.evaluatePreparationReadiness(input), payload, horizon, health};
}

function rendered(readiness, service, owner = true) {
  let notice;
  const source = fs.readFileSync(require.resolve("../app/frontend/app.js"), "utf8");
  const box = {state: {bootstrap: {preparationStatus: service}},
    setReaderStatus: (key, message, options) => { notice = {key, message, ...options}; },
    contentDiagnosticsArePrivateToOwner: () => owner, preparationNotice: app.preparationNotice};
  vm.createContext(box);
  vm.runInContext(source.slice(source.indexOf("  function renderContentReadiness("), source.indexOf("  function renderSelectedDay(")), box);
  box.renderContentReadiness(readiness);
  return notice;
}

test("October fixtures render quiet/red/red and describe actual stale and fallback conditions", async () => {
  for (const [day, devotional, complete, heartbeat, severity] of [
    [6, 8, 5, "2026-10-05T20:00:00Z", "green"],
    [8, 8, 3, "2026-10-07T20:00:00Z", "critical"],
    [10, 3, 0, "2026-10-05T19:00:00Z", "critical"]
  ]) {
    const {input, readiness} = await scenario(day, devotional, complete, heartbeat);
    assert.equal(readiness.state, severity);
    assert.equal(readiness.completeFutureDays, Math.max(0, complete - 1));
    assert.equal(readiness.henryMissingCount, devotional - complete);
    const notice = rendered(readiness, input.service);
    assert.equal(notice.key, "preparation");
    if (severity === "green") {
      assert.equal(notice.message, "");
      continue;
    }
    assert.equal(notice.urgent, severity === "critical");
    assert.match(notice.message, /Verse-by-verse commentary missing/);
    assert.match(notice.message, /full-commentary links/);
    if (day === 10) assert.match(notice.title, /hasn't run since Oct 5/);
    const short = rendered(readiness, input.service, false).message;
    assert.match(short, /verse commentary/);
    assert.doesNotMatch(short, /V2_AUTHOR|henry primary|operational|owner action/);
  }
});

test("a fresh heartbeat is required even with a complete horizon", async () => {
  const {input} = await scenario(10, 8, 6, "2026-10-10T05:00:00Z");
  assert.equal(app.evaluatePreparationReadiness(input).state, "green");
  input.service.buffer.henryGaps = []; input.service.buffer.fallbackReadingIds = [];
  input.payloads = new Map(input.entries.slice(4, 12).map(e => [e.readingId, preparationFixture().payload(e)]));
  assert.equal(app.evaluatePreparationReadiness(input).state, "green");
  input.now = Date.parse(input.service.lastRunAt) + 30 * 3600000;
  assert.equal(app.evaluatePreparationReadiness(input).heartbeatStale, true);
  assert.equal(app.evaluatePreparationReadiness(input).state, "critical");
  delete input.service.lastRunAt;
  assert.equal(app.evaluatePreparationReadiness(input).state, "critical");
});

test("December incident replay uses the measured buffers and heartbeat dates for both readers", async () => {
  // Use manager-supplied dates and counts with fabricated readings and lane details.
  for (const [day, future, lastRun, alert] of [
    [7, 7, "2026-12-04T16:00:00Z", true],
    [10, 4, "2026-12-10T10:00:00Z", false],
    [17, 6, "2026-12-17T10:00:00Z", false],
    [24, 5, "2026-12-24T10:00:00Z", false],
    [26, 6, "2026-12-26T10:00:00Z", false]
  ]) {
    const {input} = await scenario(day, 8, future + 1, lastRun, "12");
    const service = {...input.service, state: "blocked", lanes: {henry_primary: {
      lastAttemptAt: lastRun, lastOutcome: "error", lastErrorCode: "FABRICATED_AUTHOR_ERROR"
    }}};
    for (const authorId of ["dustin", "shane"]) {
      const shared = core.preparationServiceStatus({preparationStatus: service}, {authorId});
      const readiness = app.evaluatePreparationReadiness({...input, service: shared});
      assert.equal(readiness.completeFutureDays, future, `Dec ${day} ${authorId}`);
      const notice = rendered(readiness, shared, authorId === "dustin");
      assert.equal(Boolean(notice.message), alert, `Dec ${day} ${authorId}`);
      if (alert) {
        assert.equal(notice.urgent, true);
        assert.match(notice.title, /Dec 4/);
        assert.equal(notice.message.includes("FABRICATED_AUTHOR_ERROR"), authorId === "dustin");
        assert.doesNotMatch(notice.message, /material is unavailable/);
      }
    }
  }
});

test("three future days, missing today or tomorrow, unknown heartbeat, and approval each alert both readers", async () => {
  const lastRun = "2026-12-26T10:00:00Z";
  const {input, horizon} = await scenario(26, 8, 8, lastRun, "12");
  const {input: three} = await scenario(26, 8, 4, lastRun, "12");
  const missingToday = new Set(input.preparedIds);
  missingToday.delete(horizon[0].readingId);
  const missingTomorrow = new Set(input.preparedIds);
  missingTomorrow.delete(horizon[1].readingId);
  for (const [candidate, condition] of [
    [three, /commentary/],
    [{...input, preparedIds: missingToday}, /Today's study is unavailable/],
    [{...input, preparedIds: missingTomorrow}, /Tomorrow's study is unavailable/],
    [{...input, service: {...input.service, lastRunAt: undefined}}, /heartbeat is unavailable/],
    [{...input, service: {...input.service, state: "approval_required"}}, /approval/i]
  ]) {
    for (const authorId of ["dustin", "shane"]) {
      const service = core.preparationServiceStatus({preparationStatus: candidate.service}, {authorId});
      const notice = rendered(app.evaluatePreparationReadiness({...candidate, service}), service, authorId === "dustin");
      assert.match(notice.title + " " + notice.message, condition);
      if (authorId === "shane") assert.doesNotMatch(notice.message, /FABRICATED private|FABRICATED owner|BibleApp Manager/);
    }
  }
});

test("a manifest gap remains measured but quiet when six future days are complete", async () => {
  const {input, payload, horizon} = await scenario(10, 7, 7, "2026-10-10T05:00:00Z");
  input.payloads = new Map(horizon.map(entry => [entry.readingId, payload(entry)]));
  const readiness = app.evaluatePreparationReadiness(input);
  assert.equal(readiness.completeFutureDays, 6);
  assert.equal(readiness.futureTarget, 7);
  assert.equal(readiness.devotionalMissingCount, 1);
  assert.equal(readiness.state, "green");
  const owner = rendered(readiness, input.service);
  assert.equal(owner.message, "");
  const shared = rendered(readiness, input.service, false);
  assert.equal(shared.message, "");
});

test("zero scheduled readings stay quiet unless approval is required", () => {
  const now = Date.parse("2026-12-26T16:00:00Z");
  const stale = {state: "ready", lastRunAt: "2026-12-24T10:00:00Z"};
  const {entries} = preparationFixture();
  for (const window of [{}, {entries, schedule: {status: "pilot_complete"}}]) {
    for (const [service, severity] of [
      [null, "green"], [stale, "green"], [{...stale, state: "approval_required"}, "critical"]
    ]) {
      const readiness = app.evaluatePreparationReadiness({...window, service, now});
      assert.equal(readiness.target, 0);
      assert.equal(readiness.state, severity);
      for (const owner of [true, false]) {
        const notice = app.preparationNotice(readiness, service, owner);
        if (severity === "green") assert.equal(notice, null);
        else assert.equal(notice.title, "Study preparation needs approval");
      }
    }
  }
});

test("a recorded Henry denial raises the icon and survives ordinary heartbeats until an owner decision",async t=>{
  const [, {preparationStatusCandidate}] = await modules;
  const {recordProjectAuthorReceipt}=await import("../scripts/check-henry-author-gates.mjs");
  const temporary=await fs.promises.mkdtemp(path.join(await fs.promises.realpath(os.tmpdir()),"henry-approval-fixture-"));
  t.after(()=>fs.promises.rm(temporary,{recursive:true,force:true}));
  const gateRoot=path.join(temporary,"fabricated-gates");
  for(const id of ["backfill-daily-bible-reader-henry","backfill-daily-bible-reader-henry-luna-fallback"]){
    await fs.promises.mkdir(path.join(gateRoot,id),{recursive:true});
  }
  const {input}=await scenario(26,8,8,"2026-12-26T09:00:00Z","12");
  const lane="henry_recovery";
  const record=async(lane,value,clock)=>(await recordProjectAuthorReceipt(temporary,lane,value,gateRoot,
    new Date(`2026-12-26T${clock}.000Z`))).receipt;
  const merge=(prior,heartbeat,options={})=>preparationStatusCandidate(prior,{
    now:"2026-12-26T16:00:00.000Z",state:"running",heartbeat,...options
  });
  const alert=(value,expected)=>{
    for(const authorId of ["dustin","shane"]){
      const service=core.preparationServiceStatus({preparationStatus:value},{authorId});
      assert.equal(service.henryAuthorApprovals,undefined);
      const notice=rendered(app.evaluatePreparationReadiness({...input,service}),service,authorId==="dustin");
      assert.equal(Boolean(notice.message),expected);
      if(expected)assert.match(notice.title,/needs approval/);
    }
  };
  const timeout=await record(lane,{kind:"timeout"},"10:00:01");
  alert(merge(input.service,timeout),false);
  const technical=await record(lane,{kind:"terminal",shell:{exit_code:1,output:"FABRICATED Windows error 267"}},"10:00:02");
  alert(merge(input.service,technical),false);
  const denial=await record(lane,{kind:"denied"},"10:00:03");
  assert.throws(()=>merge(input.service,{...denial,attemptedAt:"2026-12-26T10:00:03.0001234Z"}),/PREPARATION_HEARTBEAT_INVALID/);
  const denied=merge(input.service,{lane:"review",lastOutcome:"no_op",lastErrorCode:""},
    {carriedHeartbeats:[denial]});
  assert.equal(denied.state,"approval_required");
  assert.match(denied.summary,/denied by automatic approval review/);
  assert.match(denied.action,/BibleApp Manager/);
  alert(denied,true);
  const lateTimeout=await record(lane,{kind:"timeout"},"10:00:04");
  const pending=merge(denied,lateTimeout,{state:"blocked",summary:"FABRICATED unrelated headline",resolveBlocker:true});
  alert(pending,true);
  const secondDenial=await record("henry_primary",{kind:"denied"},"10:00:05");
  const both=merge(pending,secondDenial);
  const ownerNote="FABRICATED-owner-reference";
  const resolution=await record(lane,{kind:"decision",deniedAt:denial.attemptedAt,decision:"approved",ownerNote},"10:00:06");
  const onlyPrimary=merge(both,resolution);
  alert(onlyPrimary,true);
  const declined=await record("henry_primary",{kind:"decision",deniedAt:secondDenial.attemptedAt,decision:"declined",ownerNote},"10:00:07");
  const resolved=merge(onlyPrimary,declined);
  assert.equal(resolved.state,"blocked");
  assert.equal(resolved.lanes.henry_primary.lastErrorCode,"HENRY_AUTHOR_OWNER_DECLINED");
  assert.ok(!JSON.stringify(resolved).includes(ownerNote));
  alert(resolved,false);
  alert(merge(resolved,secondDenial),false);
});

test("a verified primary leaves a carried historical fallback denial visible to both readers", async t => {
  const [, {preparationStatusCandidate}] = await modules;
  const {latestAuthorGate,recordProjectAuthorReceipt} = await import("../scripts/check-henry-author-gates.mjs");
  const root = await fs.promises.mkdtemp(path.join(await fs.promises.realpath(os.tmpdir()),"henry-legacy-reader-"));
  t.after(() => fs.promises.rm(root,{recursive:true,force:true}));
  const gateRoot = path.join(root,"fabricated-gates");
  const primary = "henry_primary", fallback = "henry_recovery";
  const denialStamps = {henry_primary:"2026-12-26T09:05:49Z",henry_recovery:"2026-12-27T09:45:38Z"};
  const files = {};
  for (const [lane, suffix] of [[primary,""],[fallback,"-luna-fallback"]]) {
    const dir = path.join(gateRoot,"backfill-daily-bible-reader-henry" + suffix);
    await fs.promises.mkdir(dir,{recursive:true});
    files[lane] = path.join(dir,"memory.md");
    await fs.promises.writeFile(files[lane],`FABRICATED marker history\nHENRY_AUTHOR_GATE ${denialStamps[lane]} approval_denied\n`);
  }
  const record = async (lane,input,second) => (await recordProjectAuthorReceipt(root,lane,input,gateRoot,
    new Date(`2026-12-30T10:00:${second}.000Z`))).receipt;
  const answer = lane => ({kind:"legacy-decision",legacyStamp:denialStamps[lane],decision:"approved",
    ownerNote:"FABRICATED-owner-reply"});
  const noWork = {kind:"terminal",shell:{exit_code:0,output:JSON.stringify({pipeline:"mhc-evidence-author/v2",
    action:"none",state:"no_eligible_reading"})}};
  const {input} = await scenario(30,8,8,"2026-12-30T09:00:00Z","12");
  const merge = (prior,heartbeat,carriedHeartbeats = []) => preparationStatusCandidate(prior,{
    state:"running",now:"2026-12-30T16:00:00.000Z",heartbeat,carriedHeartbeats
  });
  await record(primary,answer(primary),"01");
  const carriedDenial = await record(fallback,{kind:"legacy-denied",legacyStamp:denialStamps[fallback]},"02");
  const carry = merge(input.service,carriedDenial);
  const primaryVerified = await record(primary,noWork,"03");
  const fallbackNoWork = await record(fallback,noWork,"04");
  const pending = merge(carry,primaryVerified,[fallbackNoWork]);
  assert.equal(pending.state,"approval_required");
  assert.equal(latestAuthorGate(await fs.promises.readFile(files[primary],"utf8"),input.now),"verified");
  assert.equal(latestAuthorGate(await fs.promises.readFile(files[fallback],"utf8"),input.now),"approval_denied");
  for (const authorId of ["dustin","shane"]) {
    const service = core.preparationServiceStatus({preparationStatus:pending},{authorId});
    assert.equal(service.state,"approval_required");
    const notice = rendered(app.evaluatePreparationReadiness({...input,service}),service,authorId === "dustin");
    assert.equal(notice.title,"Study preparation needs approval");
  }
  const approved = await record(fallback,answer(fallback),"05");
  assert.equal(merge(pending,approved).state,"running");
  assert.equal(latestAuthorGate(await fs.promises.readFile(files[fallback],"utf8"),input.now),"verified");
});

function remainingPlan(count) {
  const {entries, payload, fallback} = preparationFixture();
  const horizon = entries.slice(-count);
  const service = {state: "running", lastRunAt: "2026-12-26T10:00:00Z"};
  const input = {entries, schedule: {status: "active", calendarDayIndex: horizon[0].dayIndex},
    preparedIds: new Set(horizon.map(entry => entry.readingId)),
    payloads: new Map(horizon.map(entry => [entry.readingId, payload(entry)])),
    service, now: Date.parse("2026-12-26T16:00:00Z")};
  return {input, last: horizon.at(-1), fallback};
}

test("a complete remaining plan stays quiet even with fewer than four future readings", () => {
  for (const count of [1, 2, 3, 4, 7]) {
    const {input} = remainingPlan(count);
    const readiness = app.evaluatePreparationReadiness(input);
    assert.equal(readiness.target, count);
    assert.equal(readiness.futureTarget, count - 1);
    assert.equal(readiness.completeFutureDays, count - 1);
    assert.equal(readiness.state, "green");
    for (const owner of [true, false]) {
      assert.equal(app.preparationNotice(readiness, input.service, owner), null);
    }
  }
});

test("a required Henry gap alerts for today or tomorrow at the end of the plan", () => {
  for (const [count, day] of [[1, "Today"], [2, "Tomorrow"]]) {
    for (const evidence of ["payload", "heartbeat"]) {
      const {input, last, fallback} = remainingPlan(count);
      if (evidence === "payload") {
        input.payloads.set(last.readingId, fallback(last));
      } else {
        input.payloads.clear();
        input.service.buffer = {effectiveDate: "2026-12-26", measurementComplete: true,
          readingIds: input.entries.slice(-count).map(entry => entry.readingId),
          devotionalGaps: [], henryGaps: [last.readingId], fallbackReadingIds: []};
      }
      const readiness = app.evaluatePreparationReadiness(input);
      assert.equal(readiness.consecutiveReady, count, `${day} devotional remains ready (${evidence})`);
      assert.equal(readiness.nextGapEntry, last);
      assert.equal(readiness.state, "critical", `${day} Henry gap (${evidence})`);
      for (const owner of [true, false]) {
        const notice = app.preparationNotice(readiness, input.service, owner);
        assert.match(notice.message, new RegExp(`${day}'s verse-by-verse commentary is unavailable`));
      }
    }
  }
});

test("missing Henry or devotional content still alerts with four readings left", () => {
  for (const gap of ["henry", "devotional"]) {
    const {input, last, fallback} = remainingPlan(4);
    if (gap === "henry") input.payloads.set(last.readingId, fallback(last));
    else input.preparedIds.delete(last.readingId);
    const readiness = app.evaluatePreparationReadiness(input);
    assert.equal(readiness.completeFutureDays, 2);
    assert.equal(readiness.nextGapEntry, last);
    assert.equal(readiness.state, "critical");
    for (const owner of [true, false]) {
      assert.equal(app.preparationNotice(readiness, input.service, owner).state, "critical");
    }
  }
});

test("a stale heartbeat still alerts on a complete short plan without a buffer message", () => {
  const {input} = remainingPlan(4);
  input.service.lastRunAt = "2026-12-24T10:00:00Z";
  const readiness = app.evaluatePreparationReadiness(input);
  assert.equal(readiness.state, "critical");
  const notice = app.preparationNotice(readiness, input.service, false);
  assert.match(notice.message, /hasn't run since Dec 24/);
  assert.doesNotMatch(notice.message, /Fewer than four/);
});

test("preparation counts a devotional book introduction and only requires Henry for chapters", async () => {
  const {input, horizon} = await scenario(10, 8, 8, "2026-10-10T08:00:00Z");
  const intro = {...horizon[2], kind: "book_intro", passages: []};
  input.entries[input.schedule.calendarDayIndex + 1] = intro;
  const {fallback} = preparationFixture();
  const introduction = fallback(intro);
  introduction.commentary.overview = introduction.commentary.dailyIntroduction.markdown;
  const link = introduction.commentary.henrySourceLink;
  input.payloads.set(intro.readingId, introduction);
  input.service.buffer.henryGaps = [intro.readingId];
  input.service.buffer.fallbackReadingIds = [intro.readingId];
  for (const henrySourceLink of [link, undefined]) {
    introduction.commentary.henrySourceLink = henrySourceLink;
    for (const authenticatedPayloads of [new Map(), input.payloads]) {
      const healthy = app.evaluatePreparationReadiness({...input, authenticatedPayloads});
      assert.equal(healthy.completeFutureDays, 7);
      assert.equal(healthy.henryMissingCount, 0);
      assert.equal(healthy.fallbackCount, 0);
      assert.equal(app.preparationNotice(healthy, input.service, true), null);
    }
  }

  introduction.commentary.henrySourceLink = link;
  delete introduction.commentary.overview;
  const missingIntro = app.evaluatePreparationReadiness(input);
  assert.equal(missingIntro.devotionalMissingCount, 1);
  assert.equal(missingIntro.henryMissingCount, 0);
  assert.equal(missingIntro.nextGapEntry, intro);

  introduction.commentary.overview = introduction.commentary.dailyIntroduction.markdown;
  const chapter = horizon[4];
  input.payloads.set(chapter.readingId, fallback(chapter));
  const chapterDebt = app.evaluatePreparationReadiness({...input, authenticatedPayloads: input.payloads});
  assert.equal(chapterDebt.completeFutureDays, 3);
  assert.equal(chapterDebt.henryMissingCount, 1);
  assert.equal(chapterDebt.fallbackCount, 1);
  assert.equal(chapterDebt.nextGapEntry, chapter);
});

test("complete downloaded payloads cannot hide missing manifest membership or a measured Henry gap", async () => {
  const {input, payload, horizon} = await scenario(10, 3, 0, "2026-10-10T05:00:00Z");
  input.payloads = new Map(horizon.map(e => [e.readingId, payload(e)]));
  let result = app.evaluatePreparationReadiness(input);
  assert.equal(result.state, "critical"); assert.equal(result.devotionalMissingCount, 5);
  assert.equal(result.completeFutureDays, 0);
  // Calendar and payload paths share exactly the same evaluator and horizon.
  const source = fs.readFileSync(require.resolve("../app/frontend/app.js"), "utf8");
  assert.match(source, /renderContentReadiness\(currentContentReadiness\(\)\)/);
  assert.match(source, /verifiedPreparation = \{[^}]*payloads: payloadByReadingId/);
});

test("fresh authenticated publication evidence supersedes stale status, and a measured heartbeat supersedes cached fallbacks", async () => {
  const {input, payload, horizon} = await scenario(10, 8, 2, "2026-10-10T08:00:00Z");
  const completed = new Map(horizon.map(entry => [entry.readingId, payload(entry)]));
  assert.equal(app.evaluatePreparationReadiness({...input, payloads: completed}).completeFutureDays, 1);

  const tested = app.evaluatePreparationReadiness({...input, authenticatedPayloads: completed});
  assert.equal(tested.completeFutureDays, 7);
  assert.equal(tested.fallbackCount, 0);
  assert.equal(app.preparationNotice(tested, input.service, true), null);
  const {input: ready} = await scenario(10, 8, 8, "2026-10-10T15:00:00Z");
  assert.equal(app.evaluatePreparationReadiness({...input, service: ready.service}).completeFutureDays, 7);

  const missing = new Set(input.preparedIds);
  missing.delete(horizon[0].readingId);
  assert.equal(app.evaluatePreparationReadiness({...input, preparedIds: missing, authenticatedPayloads: completed}).state, "critical");
});

test("heartbeat no-op/success/blocked receipts preserve other lanes, last success, and reject a false ready claim", async () => {
  const [, {preparationStatusCandidate}] = await modules;
  const {input} = await scenario(10, 8, 2, "2026-10-05T19:00:00Z");
  const previous = input.service;
  const noOp = preparationStatusCandidate(previous, {state: "running", now: "2026-10-10T16:00:00Z",
    heartbeat: {lane: "daily", lastOutcome: "no_op", buffer: previous.buffer}});
  assert.equal(noOp.lastRunAt, "2026-10-10T16:00:00Z"); assert.equal(noOp.lastSuccessAt, noOp.lastRunAt);
  assert.deepEqual(noOp.lanes.henry_primary, previous.lanes.henry_primary);
  const blocked = preparationStatusCandidate(noOp, {state: "blocked", now: "2026-10-10T17:00:00Z",
    heartbeat: {lane: "henry_primary", lastOutcome: "blocked", lastErrorCode: "V2_AUTHOR_MODEL_UNAVAILABLE"}});
  assert.equal(blocked.lastSuccessAt, noOp.lastSuccessAt);
  assert.equal(blocked.lanes.daily.lastOutcome, "no_op");
  assert.throws(() => preparationStatusCandidate(blocked, {state: "ready"}), /COMPLETE_BUFFER/);
  assert.throws(() => preparationStatusCandidate(blocked, {state: "blocked", heartbeat: {lane: "daily", lastOutcome: "error", lastErrorCode: "raw private error text"}}), /HEARTBEAT_INVALID/);
});

test("the aggregate keeps the latest recorded publication or health success across unrelated and incomplete runs", async () => {
  const [, {preparationStatusCandidate}] = await modules;
  const {input} = await scenario(10, 3, 0, "2026-10-05T19:00:00Z");
  const previous = input.service;
  const dailySuccess = "2026-10-09T08:00:00Z";
  previous.lanes.daily = {lastAttemptAt: "2026-10-10T09:00:00Z", lastSuccessAt: dailySuccess,
    lastOutcome: "no_op", lastErrorCode: ""};
  previous.lanes.henry_primary.lastSuccessAt = "2026-10-10T09:00:00Z";
  const incomplete = preparationStatusCandidate(previous, {state: "running", now: "2026-10-10T15:00:00Z",
    heartbeat: {lane: "daily", lastOutcome: "no_op", buffer: previous.buffer}});
  assert.equal(incomplete.lastSuccessAt, dailySuccess);
  assert.equal(incomplete.lanes.daily.lastSuccessAt, dailySuccess);
  const authored = preparationStatusCandidate(incomplete, {state: "running", now: "2026-10-10T16:00:00Z",
    heartbeat: {lane: "henry_primary", lastOutcome: "success"}});
  assert.equal(authored.lastSuccessAt, dailySuccess);
});

test("a verified named publication updates the heartbeat even while another Henry layer remains pending", async () => {
  const [, {preparationStatusAfterPublication}] = await modules;
  const {input, health, horizon} = await scenario(10, 8, 7, "2026-10-10T05:00:00Z");
  const readingId = horizon[0].readingId;
  const now = "2026-10-10T16:00:00Z";
  const options = {lane: "review", readingId, now, health, named: {readingId, status: "ready", henryLayerStatus: "complete"}};
  const next = preparationStatusAfterPublication(input.service, options);
  assert.equal(next.state, "running");
  assert.equal(next.lastSuccessAt, now);
  assert.equal(next.lanes.review.lastSuccessAt, now);
  assert.deepEqual(next.buffer.henryGaps, [horizon[7].readingId]);
  const olderReadingId = "FABRICATED-HISTORICAL-READING";
  const historical = preparationStatusAfterPublication(input.service, {...options, readingId: olderReadingId,
    named: {...options.named, readingId: olderReadingId}});
  assert.equal(historical.lastSuccessAt, now);
  assert.deepEqual(historical.buffer.readingIds, next.buffer.readingIds);
  const devotional = preparationStatusAfterPublication(input.service, {...options, lane: "daily",
    named: {...options.named, henryLayerStatus: "fallback"}});
  assert.equal(devotional.lanes.daily.lastSuccessAt, now);
  assert.throws(() => preparationStatusAfterPublication(input.service, {...options, named: {...options.named, readingId: olderReadingId}}),
    /PREPARATION_PUBLICATION_READBACK_REQUIRED/);
  assert.throws(() => preparationStatusAfterPublication(input.service, {...options, named: {...options.named, henryLayerStatus: "fallback"}}),
    /PREPARATION_PUBLICATION_READBACK_REQUIRED/);
  assert.throws(() => preparationStatusAfterPublication(input.service, {...options, health: {...health, status: "error"}}),
    /PREPARATION_PUBLICATION_READBACK_REQUIRED/);
});

test("bootstrap exposes shared liveness without owner details and recomputes inflated buffer counts", async () => {
  const {input} = await scenario(10, 3, 0, "2026-10-05T19:00:00Z");
  input.service.buffer.completeFutureDays = 99;
  input.service.buffer.privateFileId = "FABRICATED-PRIVATE-FIELD";
  const short = core.preparationServiceStatus({preparationStatus: input.service}, {authorId: "shane"});
  assert.equal(short.buffer.completeFutureDays, 0);
  assert.equal(short.lastRunAt, input.service.lastRunAt);
  for (const field of ["summary", "action", "lanes"]) assert.equal(short[field], undefined);
  assert.equal(short.buffer.privateFileId, undefined);
  assert.equal(core.preparationServiceStatus({preparationStatus: input.service}, {authorId: "outsider"}), null);
});

test("a daily no-op preserves another lane's blocker and both readers stay quiet with full content/fresh heartbeat", async () => {
  const [, {preparationStatusCandidate}] = await modules;
  const {input} = await scenario(10, 8, 8, "2026-10-10T05:00:00Z");
  input.service.state = "blocked";
  input.service.summary = "FABRICATED Henry configuration is blocked.";
  input.service.lanes.henry_primary = {lastAttemptAt: input.service.lastRunAt, lastOutcome: "blocked", lastErrorCode: "V2_AUTHOR_MODEL_UNAVAILABLE"};
  const next = preparationStatusCandidate(input.service, {state: "ready", summary: "FABRICATED daily no-op passed", now: "2026-10-10T15:00:00Z",
    heartbeat: {lane: "daily", lastOutcome: "no_op", buffer: input.service.buffer}});
  assert.equal(next.state, "blocked"); assert.equal(next.summary, input.service.summary);
  assert.deepEqual(next.lanes.henry_primary, input.service.lanes.henry_primary);
  for (const authorId of ["dustin", "shane"]) {
    const service = core.preparationServiceStatus({preparationStatus: {...next, state: "ready"}}, {authorId});
    assert.equal(service.hasUnresolvedLaneError, true);
    const readiness = app.evaluatePreparationReadiness({...input, service});
    assert.equal(readiness.blocked, true);
    assert.equal(readiness.state, "green");
    assert.equal(app.preparationNotice(readiness, service, authorId === "dustin"), null);
  }
  const sameLaneNoOp = preparationStatusCandidate(next, {state: "running", now: "2026-10-10T15:30:00Z", heartbeat: {lane: "henry_primary", lastOutcome: "no_op"}});
  assert.equal(sameLaneNoOp.lanes.henry_primary.lastErrorCode, "V2_AUTHOR_MODEL_UNAVAILABLE");
  const retryStart = preparationStatusCandidate(next, {state: "running", heartbeat: {lane: "henry_primary", lastOutcome: "running"}});
  assert.equal(retryStart.state, "blocked");
  assert.equal(retryStart.lanes.henry_primary.lastErrorCode, "V2_AUTHOR_MODEL_UNAVAILABLE");
  const legacy = {schemaVersion: "preparation-status/v1", state: "blocked", updatedAt: "2026-10-10T12:00:00Z", summary: "FABRICATED legacy blocker", action: ""};
  const migrated = preparationStatusCandidate(legacy, {state: "running", heartbeat: {lane: "daily", lastOutcome: "no_op"}});
  assert.equal(migrated.state, "blocked");
  assert.equal(preparationStatusCandidate(migrated, {state: "running", heartbeat: {lane: "daily", lastOutcome: "no_op"}}).state, "blocked");
  assert.equal(preparationStatusCandidate(migrated, {state: "running", resolveBlocker: true, heartbeat: {lane: "daily", lastOutcome: "success"}}).state, "running");
});

test("a clean Henry drain clears only its own exhausted reading after authenticated publication", async () => {
  const [, {exhaustedHenryIncidentReading, preparationStatusCandidate}] = await modules;
  const {input, horizon} = await scenario(10, 8, 8, "2026-10-10T05:00:00Z");
  const now = "2026-10-10T17:00:00Z";
  const lane = "henry_primary";
  const readingId = horizon[4].readingId;
  const blocked = preparationStatusCandidate(input.service, {state: "blocked", now,
    summary: "FABRICATED candidate exhaustion", action: "FABRICATED await fallback",
    heartbeat: {lane, lastOutcome: "blocked", lastErrorCode: "V2_CANDIDATE_EXHAUSTED", incidentReadingId: readingId}});
  const published = {readingId, status: "ready", henryLayerStatus: "complete"};
  const drain = {lane, lastOutcome: "no_op", lastErrorCode: "", cleanRun: true};
  const tick = (previous, heartbeat, verifiedPublication) => preparationStatusCandidate(previous,
    {state: "ready", now, heartbeat, verifiedPublication});
  const reviewed = tick(blocked, {lane: "review", lastOutcome: "success"}, published);
  assert.equal(reviewed.state, "blocked");
  assert.equal(reviewed.lanes[lane].incidentReadingId, readingId);
  assert.equal(exhaustedHenryIncidentReading(reviewed, drain), readingId);
  assert.equal(core.preparationServiceStatus({preparationStatus: reviewed}, {authorId: "dustin"}).lanes[lane].incidentReadingId, undefined);
  for (const proof of [undefined, {...published, readingId: horizon[3].readingId}, {...published, henryLayerStatus: "fallback"}]) {
    assert.equal(tick(reviewed, drain, proof).lanes[lane].lastErrorCode, "V2_CANDIDATE_EXHAUSTED");
  }
  assert.equal(tick(reviewed, {...drain, cleanRun: false}, published).state, "blocked");
  assert.equal(tick(reviewed, {lane, lastOutcome: "success"}, published).state, "blocked");
  assert.equal(tick(reviewed, {...drain, lastOutcome: "success"}, published).state, "ready");
  const cleared = tick(reviewed, drain, published);
  assert.equal(cleared.state, "ready");
  assert.doesNotMatch(cleared.summary, /candidate exhaustion/);
  assert.equal(cleared.action, "");
  assert.equal(cleared.hasUnresolvedLaneError, undefined);
  assert.deepEqual(cleared.lanes[lane], {lastAttemptAt: now, lastOutcome: "no_op", lastErrorCode: ""});
  const anotherBlock = preparationStatusCandidate(reviewed, {state: "blocked", now,
    heartbeat: {lane: "daily", lastOutcome: "blocked", lastErrorCode: "FABRICATED_PUBLICATION_HOLD"}});
  const stillBlocked = tick(anotherBlock, drain, published);
  assert.equal(stillBlocked.state, "blocked");
  assert.equal(stillBlocked.lanes.daily.lastErrorCode, "FABRICATED_PUBLICATION_HOLD");
  assert.equal(stillBlocked.lanes[lane].lastErrorCode, "");
  assert.doesNotMatch(stillBlocked.summary, /candidate exhaustion/);
});

test("the actual status CLI stages a no-op heartbeat without mutating the manifest or its content pointers", () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dbr-fabricated-status-"));
  try {
    const privateRoot = path.join(temporary, "private-content");
    fs.mkdirSync(privateRoot);
    const manifest = {schemaVersion: "private-manifest/v1", readings: {"FABRICATED-ONE": {fixturePointer: "FABRICATED UNCHANGED POINTER"}},
      preparationStatus: {schemaVersion: "preparation-status/v1", state: "blocked", updatedAt: "2026-10-05T19:00:00Z",
        summary: "FABRICATED retained Henry blocker", action: "FABRICATED correction required"}};
    const text = JSON.stringify(manifest) + "\n";
    fs.writeFileSync(path.join(privateRoot, "private-manifest.json"), text);
    fs.writeFileSync(path.join(temporary, "receipt.json"), JSON.stringify({lane: "daily", lastOutcome: "no_op"}));
    const command = spawnSync(process.execPath, [path.resolve(__dirname, "../scripts/prepare-service-status.mjs"),
      "running", "FABRICATED daily no-op", "", "--heartbeat", "receipt.json"], {cwd: temporary, encoding: "utf8"});
    assert.equal(command.status, 0, command.stderr);
    assert.deepEqual(JSON.parse(command.stdout), {state: "blocked", candidatePrepared: true, published: false});
    assert.equal(fs.readFileSync(path.join(privateRoot, "private-manifest.json"), "utf8"), text);
    const candidate = JSON.parse(fs.readFileSync(path.join(privateRoot, "automation/staging/service-status/manifest-candidate.json")));
    assert.deepEqual(candidate.readings, manifest.readings);
    assert.equal(candidate.preparationStatus.lanes.daily.lastOutcome, "no_op");
    assert.ok(Number.isFinite(Date.parse(candidate.preparationStatus.lastRunAt)));
    assert.equal(candidate.preparationStatus.summary, manifest.preparationStatus.summary);
  } finally {
    const resolved = fs.realpathSync(temporary);
    assert.ok(resolved.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(resolved, {recursive: true, force: true});
  }
});

const authorAttempt = "2026-12-24T06:05:00.125Z";
const carryTime = "2026-12-24T07:20:00.000Z";
const fabricatedBlockedAuthor = {lane: "henry_primary", lastOutcome: "blocked",
  lastErrorCode: "V2_SOURCE_PACKET_TOO_LARGE", attemptedAt: authorAttempt};

test("the review heartbeat carries both author lanes at their original times through the reader projection", async () => {
  const [, {preparationStatusCandidate}] = await modules;
  const priorTime = "2026-12-23T06:05:00Z";
  const {input} = await scenario(10, 8, 8, priorTime);
  input.service.lanes.henry_primary.lastSuccessAt = priorTime;
  const recovery = {lane: "henry_recovery", lastOutcome: "success", attemptedAt: "2026-12-24T06:45:00Z"};
  const result = preparationStatusCandidate(input.service, {state: "running", now: carryTime,
    heartbeat: {lane: "review", lastOutcome: "no_op"}, carriedHeartbeats: [fabricatedBlockedAuthor, recovery]});
  assert.equal(result.state, "blocked");
  assert.equal(result.lastRunAt, carryTime);
  assert.equal(result.lastSuccessAt, priorTime);
  assert.equal(result.lanes.henry_primary.lastSuccessAt, priorTime);
  assert.equal(result.lanes.henry_recovery.lastSuccessAt, undefined);
  assert.deepEqual(result.buffer, input.service.buffer);
  const manifest = {preparationStatus: result};
  const owner = core.preparationServiceStatus(manifest, {authorId: "dustin"});
  assert.deepEqual(owner.lanes.henry_primary, {lastAttemptAt: authorAttempt, lastOutcome: "blocked",
    lastErrorCode: "V2_SOURCE_PACKET_TOO_LARGE"});
  assert.equal(owner.lanes.henry_recovery.lastAttemptAt, recovery.attemptedAt);
  assert.equal(owner.lanes.review.lastAttemptAt, carryTime);
  assert.equal(owner.hasUnresolvedLaneError, true);
  const other = core.preparationServiceStatus(manifest, {authorId: "shane"});
  assert.equal(other.hasUnresolvedLaneError, true);
  assert.equal(other.lanes, undefined);
});

test("timestamp validation rejects future and invalid dates, and old receipts cannot roll back state", async () => {
  const [, {preparationStatusCandidate, preparationHeartbeatPlan}] = await modules;
  const {input} = await scenario(10, 8, 8, authorAttempt);
  const options = {state: "running", now: carryTime};
  for (const attemptedAt of ["2026-12-24T07:20:00.001Z", "2026-02-30T06:00:00Z", "2026-12-24T24:00:00Z",
    "2026-12-24", "2026-12-24T06:00:00", "December 24, 2026", null, 0]) {
    for (const receiptOptions of [{heartbeat: {...fabricatedBlockedAuthor, attemptedAt}},
      {carriedHeartbeats: [{...fabricatedBlockedAuthor, attemptedAt}]}]) {
      assert.throws(() => preparationStatusCandidate(input.service, {...options, ...receiptOptions}), /PREPARATION_HEARTBEAT_INVALID/);
    }
  }
  const older = {...fabricatedBlockedAuthor, attemptedAt: "2026-12-23T06:05:00Z"};
  const stale = preparationStatusCandidate(input.service, {...options, state: "blocked",
    summary: "FABRICATED stale error", heartbeat: older});
  assert.deepEqual(stale, input.service);
  // The second timestamp denotes exactly the same instant as the live one.
  for (const receipt of [older, {...fabricatedBlockedAuthor, attemptedAt: "2026-12-24T01:05:00.125-05:00"}]) {
    const {updates, skippedCarriedHeartbeats} = preparationHeartbeatPlan(input.service, {...options, carriedHeartbeats: [receipt]});
    assert.equal(updates.size, 0);
    assert.deepEqual(skippedCarriedHeartbeats, [{lane: receipt.lane, reason: "not_newer"}]);
  }
  const missingTime = {lane: "henry_primary", lastOutcome: "no_op"};
  const legacy = preparationStatusCandidate(input.service, {...options, heartbeat: missingTime});
  assert.equal(legacy.lanes.henry_primary.lastAttemptAt, carryTime);
  for (const carriedHeartbeats of [[missingTime], [{...fabricatedBlockedAuthor, lane: "daily"}],
    [{...fabricatedBlockedAuthor, buffer: undefined}], [fabricatedBlockedAuthor, fabricatedBlockedAuthor]]) {
    assert.throws(() => preparationStatusCandidate(input.service, {...options, carriedHeartbeats}), /PREPARATION_HEARTBEAT_INVALID/);
  }
  assert.throws(() => preparationStatusCandidate(input.service, {...options, heartbeat: missingTime,
    carriedHeartbeats: [fabricatedBlockedAuthor]}), /PREPARATION_HEARTBEAT_INVALID/);
  const futureRun = "2026-12-24T08:00:00Z";
  const withLaterRun = {...input.service, lastRunAt: futureRun};
  const next = preparationStatusCandidate(withLaterRun, {...options, heartbeat: {lane: "review", lastOutcome: "no_op"}});
  assert.equal(next.lastRunAt, futureRun);
  const timedPublication = preparationStatusCandidate(input.service, {...options,
    heartbeat: {lane: "review", lastOutcome: "success", attemptedAt: "2026-12-24T07:00:00Z"}});
  assert.equal(timedPublication.lastRunAt, "2026-12-24T07:00:00Z");
  assert.equal(timedPublication.lastSuccessAt, timedPublication.lastRunAt);
  assert.equal(timedPublication.lanes.review.lastSuccessAt, timedPublication.lastRunAt);
});

test("carried retries retain blocks and carried successes clear only their own eligible incident", async () => {
  const [, {preparationStatusCandidate, preparationStatusAfterPublication}] = await modules;
  const {input, horizon, health} = await scenario(10, 8, 8, "2026-12-23T06:05:00Z");
  const attemptedAt = "2026-12-24T06:45:00Z";
  const lane = "henry_primary";
  const recovery = "henry_recovery";
  const readingId = horizon[0].readingId;
  const options = {state: "ready", now: carryTime, heartbeat: {lane: "review", lastOutcome: "no_op"}};
  const blocked = preparationStatusCandidate(input.service, {...options, carriedHeartbeats: [
    {...fabricatedBlockedAuthor, lastErrorCode: "V2_CANDIDATE_EXHAUSTED", incidentReadingId: readingId},
    {...fabricatedBlockedAuthor, lane: recovery}]});
  const retain = preparationStatusCandidate(blocked, {...options, carriedHeartbeats: [
    {lane, attemptedAt, lastOutcome: "no_op", cleanRun: true}, {lane: recovery, attemptedAt, lastOutcome: "running"}]});
  assert.equal(retain.lanes[lane].incidentReadingId, readingId);
  assert.equal(retain.lanes[lane].lastErrorCode, "V2_CANDIDATE_EXHAUSTED");
  assert.equal(retain.lanes[recovery].lastErrorCode, "V2_SOURCE_PACKET_TOO_LARGE");
  assert.equal(retain.lanes[recovery].lastAttemptAt, attemptedAt);
  const success = {lane, attemptedAt, lastOutcome: "success", cleanRun: true};
  const named = {readingId, status: "ready", henryLayerStatus: "complete"};
  const unverified = preparationStatusCandidate(blocked, {...options, carriedHeartbeats: [success],
    verifiedCarriedPublications: new Map([[recovery, named]])});
  assert.equal(unverified.lanes[lane].lastOutcome, "blocked");
  const cleared = preparationStatusAfterPublication(blocked, {lane: "review", readingId, named, health, now: carryTime,
    carriedHeartbeats: [success, {lane: recovery, attemptedAt, lastOutcome: "success"}],
    verifiedCarriedPublications: new Map([[lane, named]])});
  assert.equal(cleared.state, "ready");
  assert.equal(cleared.lanes[lane].lastOutcome, "success");
  assert.equal(cleared.lanes[lane].incidentReadingId, undefined);
  assert.equal(cleared.lanes[lane].lastAttemptAt, attemptedAt);
  assert.equal(cleared.lanes[recovery].lastOutcome, "success");
  assert.equal(cleared.lanes[lane].lastSuccessAt, undefined);
  assert.equal(cleared.lanes[recovery].lastSuccessAt, undefined);
  assert.equal(cleared.lanes.review.lastSuccessAt, carryTime);
  assert.equal(cleared.lastSuccessAt, carryTime);
});

test("the CLI stages an invoking receipt plus two carried lanes and reports a stale author receipt", t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dbr-fabricated-carry-"));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const privateRoot = path.join(temporary, "private-content");
  fs.mkdirSync(privateRoot);
  const authorTime = new Date(Date.now() - 86400000).toISOString();
  const manifest = {readings: {"FABRICATED-ONE": {fixturePointer: "FABRICATED UNCHANGED POINTER"}},
    preparationStatus: {schemaVersion: "preparation-status/v1", state: "running", updatedAt: authorTime,
      lanes: {henry_recovery: {lastAttemptAt: authorTime, lastOutcome: "success", lastErrorCode: ""}}}};
  const baseline = path.join(privateRoot, "private-manifest.json");
  fs.writeFileSync(baseline, JSON.stringify(manifest));
  for (const [name, receipt] of Object.entries({review: {lane: "review", lastOutcome: "no_op"},
    primary: {...fabricatedBlockedAuthor, attemptedAt: authorTime},
    fallback: {lane: "henry_recovery", lastOutcome: "blocked", lastErrorCode: "FABRICATED_STALE", attemptedAt: authorTime}})) {
    fs.writeFileSync(path.join(temporary, name + ".json"), JSON.stringify(receipt));
  }
  const run = spawnSync(process.execPath, [path.resolve(__dirname, "../scripts/prepare-service-status.mjs"),
    "running", "FABRICATED review wake", "", "--heartbeat", "review.json",
    "--carry-heartbeat", "primary.json", "--carry-heartbeat", "fallback.json"], {cwd: temporary, encoding: "utf8"});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {state: "blocked", candidatePrepared: true, published: false,
    skippedCarriedHeartbeats: [{lane: "henry_recovery", reason: "not_newer"}]});
  assert.deepEqual(JSON.parse(fs.readFileSync(baseline)), manifest);
  const candidate = JSON.parse(fs.readFileSync(path.join(privateRoot, "automation/staging/service-status/manifest-candidate.json")));
  assert.deepEqual(candidate.readings, manifest.readings);
  assert.equal(candidate.preparationStatus.lanes.henry_primary.lastAttemptAt, authorTime);
  assert.equal(candidate.preparationStatus.lanes.review.lastOutcome, "no_op");
  assert.deepEqual(candidate.preparationStatus.lanes.henry_recovery, manifest.preparationStatus.lanes.henry_recovery);
});

test("the CLI verifies the named publication before clearing a carried exhausted incident", async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dbr-fabricated-carried-incident-"));
  t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
  const writeJson = (file, value) => fs.writeFileSync(path.join(temporary, file), JSON.stringify(value));
  fs.mkdirSync(path.join(temporary, "private-content"));
  fs.mkdirSync(path.join(temporary, "config"));
  const priorTime = new Date(Date.now() - 86400000).toISOString();
  const attemptedAt = new Date(Date.now() - 60000).toISOString();
  const {horizon, payload, input} = await scenario(10, 8, 8, priorTime);
  const reading = horizon[0];
  const readingId = reading.readingId;
  const plan = {entries: [reading], planVersion: reading.planVersion};
  const lane = "henry_primary";
  input.service.state = "blocked";
  input.service.lanes[lane] = {lastAttemptAt: priorTime, lastOutcome: "blocked",
    lastErrorCode: "V2_CANDIDATE_EXHAUSTED", incidentReadingId: readingId};
  writeJson("private-content/private-manifest.json", {readings: {[readingId]: {}}, preparationStatus: input.service});
  writeJson("config/pages-pwa-public.json", {schemaVersion: "dbr-pages-public-config/v2", enabled: true,
    backendWebAppUrl: "https://script.google.com/macros/s/" + "FABRICATED_AUTHOR_INCIDENT_ENDPOINT/exec"});
  writeJson("private-content/reader-codes.json", [{authorId: "dustin", readerCode: "FABRICATED_AUTHOR_INCIDENT_CODE"}]);
  writeJson("author.json", {lane, attemptedAt, lastOutcome: "no_op", cleanRun: true});
  writeJson("review.json", {lane: "review", lastOutcome: "no_op"});
  writeJson("mock-response.json", {bootstrap: {plan, preparedReadingIds: [readingId]},
    payloadBatch: {planVersion: plan.planVersion, payloads: {[readingId]: payload(reading)}}});
  fs.writeFileSync(path.join(temporary, "mock-fetch.cjs"), `
    const {bootstrap, payloadBatch} = require("./mock-response.json");
    globalThis.fetch = async (_url, {body}) => {
      const data = body.get("method") === "getBootstrapData" ? bootstrap : payloadBatch;
      const response = {channel: "dbr-rpc-response/v1", requestId: body.get("request_id"),
        responseNonce: body.get("response_nonce"), ok: true, result: {ok: true, data}};
      const escaped = JSON.stringify(JSON.stringify(response)).slice(1, -1);
      return {ok: true, url: "https://script.googleusercontent.com/macros/echo",
        text: async () => 'window.top.postMessage(' + escaped + ',"https://dcr-cmyk648.github.io");'};
    };`);
  const run = spawnSync(process.execPath, ["--require", "./mock-fetch.cjs",
    path.resolve(__dirname, "../scripts/prepare-service-status.mjs"), "running", "FABRICATED review wake", "",
    "--heartbeat", "review.json", "--carry-heartbeat", "author.json"], {cwd: temporary, encoding: "utf8"});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const candidatePath = path.join(temporary, "private-content/automation/staging/service-status/manifest-candidate.json");
  const status = JSON.parse(fs.readFileSync(candidatePath)).preparationStatus;
  assert.equal(status.state, "running");
  assert.deepEqual(status.lanes[lane], {lastAttemptAt: attemptedAt, lastOutcome: "no_op", lastErrorCode: ""});
});
