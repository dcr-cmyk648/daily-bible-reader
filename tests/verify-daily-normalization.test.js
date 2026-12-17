const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const verifier = import("../scripts/verify-daily-normalization.mjs");
const workOrders = import("../scripts/lib/rolling-study-work-order.mjs");
const read = file => readFileSync(path.join(__dirname, "..", file));
const builder = read("app/apps-script/Code.gs");
const serverCore = read("app/shared/server-core.js");
const protocol = JSON.parse(read("config/daily-study-protocol.json"));
const encode = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function fixture({chapter = 10, verse = 12, issuedAt = "2026-12-16T05:20:00Z"} = {}) {
  const {buildRollingStudyWorkOrder} = await workOrders;
  const readingId = "FABRICATED-JOB-" + (chapter ?? "INTRO");
  const entry = {
    readingId, dayIndex: 1, kind: chapter ? "chapter" : "book_intro",
    passages: chapter ? [{bookId: "JOB", chapter, verseCount: 22}] : []
  };
  const plan = {planVersion: "fabricated-study-plan", entries: [entry]};
  const order = buildRollingStudyWorkOrder({
    plan, privatePlan: {...plan, entries: []}, protocol, today: "2026-12-16", issuedAt,
    appConfig: {sharedStartDate: "2026-12-16", futureLookaheadDays: 7}
  });
  const markdown = Buffer.from("# Fabricated study\n\n## Comprehensive synthesis\n\n" +
    "### Fabricated heading\n\nFabricated deep study. {{cite:fabricated_reference}}\n");
  const metadata = encode({
    readingId, schemaVersion: "commentary/v3",
    ...(chapter ? {verseOfTheDay: {bookId: "JOB", chapter, verse}} : {}),
    dailyIntroduction: {sourceIds: ["fabricated_intro"]},
    commentarySummary: {paragraphs: [
      {markdown: "Fabricated paragraph.", sourceIds: ["fabricated_reference", "fabricated_intro"]},
      {markdown: "Another fabricated paragraph.", sourceIds: ["fabricated_reference"]}
    ]},
    comprehensiveSynthesis: {markdown: markdown.toString(), sourceIds: ["fabricated_reference"]},
    ...(chapter ? {henrySourceLink: {sourceId: "fabricated_henry"}} : {}),
    generation: {contentHash: digest(markdown)}
  });
  const registry = encode({schemaVersion: "source-registry/v1", sources: [
    {sourceId: "fabricated_reference", title: "Fabricated reference", summaryUseStatus: "included"},
    {sourceId: "fabricated_intro", title: "Fabricated introduction", summaryUseStatus: "consulted"},
    {sourceId: "fabricated_henry", title: "Fabricated Henry entry", summaryUseStatus: "included"}
  ]});
  const hashes = {
    readingId, workOrderId: order.workOrderId, markdownSha256: digest(markdown), metadataSha256: digest(metadata)
  };
  const review = encode({...hashes, primaryDirectReview: true, sourceClaimsChecked: true,
    rightsAndCitationsChecked: true, noScriptureStored: true});
  const files = [["content", markdown], ["metadata", metadata], ["registry", registry], ["plan", encode(plan)]]
    .map(([role, bytes]) => ({role, bytes: bytes.length, sha256: digest(bytes)}));
  const bundle = encode({...hashes, sourceValidationPassed: true, strictUnfilteredPrivateValidationPassed: true,
    fullCheckExit: 0, freshness: {current: true}, files});
  return {"work-order": encode(order), review, bundle, markdown, metadata, registry, plan: encode(plan), builder, serverCore};
}

for (const [chapter, verse] of [[10, 12], [11, 7]]) {
  test("fabricated Job " + chapter + " retains the exact verse and derives zero differences", async () => {
    const {evaluateDailyNormalization} = await verifier;
    const inputs = await fixture({chapter, verse});
    const {diagnostic, payload} = evaluateDailyNormalization(inputs);
    assert.deepEqual(diagnostic.differencePaths, []);
    assert.deepEqual(payload.commentary.verseOfTheDay, {bookId: "JOB", chapter, verse});
    assert.deepEqual(payload.commentary.keyInsights[0].sourceIds, ["fabricated_reference", "fabricated_intro"]);
    assert.deepEqual(payload.sources.map(source => source.sourceId),
      ["fabricated_intro", "fabricated_reference", "fabricated_henry"]);
    assert.match(payload.commentary.comprehensiveSynthesis.markdown, /^### Fabricated heading/);
    assert.deepEqual(evaluateDailyNormalization(inputs, diagnostic), {diagnostic, payload});
  });
}

test("fabricated book introduction derives the absent-to-null change", async () => {
  const {evaluateDailyNormalization} = await verifier;
  const inputs = await fixture({chapter: null});
  assert.equal(Object.hasOwn(JSON.parse(inputs.metadata), "verseOfTheDay"), false);
  const {diagnostic, payload} = evaluateDailyNormalization(inputs);
  assert.equal(payload.commentary.verseOfTheDay, null);
  assert.deepEqual(diagnostic.differencePaths, ["/verseOfTheDay"]);
  assert.deepEqual(evaluateDailyNormalization(inputs, diagnostic).payload, payload);
});

test("a previous work order's diagnostic fails before current admission", async () => {
  const {evaluateDailyNormalization} = await verifier;
  const {diagnostic} = evaluateDailyNormalization(await fixture());
  const current = await fixture({chapter: 11, verse: 7});
  assert.throws(() => evaluateDailyNormalization(current, diagnostic), /DAILY_DIAGNOSTIC_STALE_BINDING/);
});

test("reissuing the same stable work order ID still invalidates an old diagnostic", async () => {
  const {evaluateDailyNormalization} = await verifier;
  const {diagnostic} = evaluateDailyNormalization(await fixture());
  const current = await fixture({issuedAt: "2026-12-16T08:20:00Z"});
  assert.equal(JSON.parse(current["work-order"]).workOrderId, diagnostic.binding.workOrderId);
  assert.throws(() => evaluateDailyNormalization(current, diagnostic), /DAILY_DIAGNOSTIC_STALE_BINDING/);
});

for (const [name, mutate, error] of [
  ["markdown", bytes => Buffer.concat([bytes, Buffer.from("\nChanged fabricated Markdown.")]),
    /DAILY_DIAGNOSTIC_REVIEW_BYTES_CHANGED/],
  ["metadata", bytes => encode({...JSON.parse(bytes), overview: "Changed fabricated overview."}),
    /DAILY_DIAGNOSTIC_REVIEW_BYTES_CHANGED/],
  ["registry", bytes => {
    const registry = JSON.parse(bytes);
    registry.sources[0].title = "Changed fabricated source title.";
    return encode(registry);
  }, /DAILY_DIAGNOSTIC_BUNDLE_BYTES_CHANGED:registry/],
  ["builder", bytes => Buffer.concat([bytes, Buffer.from("\n")]), /DAILY_DIAGNOSTIC_BUILDER_MISMATCH/]
]) {
  test("changed " + name + " fails before admission", async () => {
    const {evaluateDailyNormalization} = await verifier;
    const inputs = await fixture();
    const {diagnostic} = evaluateDailyNormalization(inputs);
    const changed = {...inputs, [name]: mutate(inputs[name])};
    assert.throws(() => evaluateDailyNormalization(changed, diagnostic), error);
  });
}

test("matching diagnostic bindings cannot excuse an edited diagnostic", async () => {
  const {evaluateDailyNormalization} = await verifier;
  const inputs = await fixture();
  const {diagnostic} = evaluateDailyNormalization(inputs);
  const changed = {...diagnostic, differencePaths: ["/verseOfTheDay"]};
  assert.throws(() => evaluateDailyNormalization(inputs, changed), /DAILY_DIAGNOSTIC_RECORD_MISMATCH/);
});

test("independent reconstruction holds when a changed server core alters the verse", async () => {
  const {evaluateDailyNormalization} = await verifier;
  const inputs = await fixture();
  const wrongVerse = Buffer.from("\nconst validateApprovedVerse = DBRServerCore.validateVerseOfTheDay;\n" +
    "DBRServerCore = {...DBRServerCore, validateVerseOfTheDay: (selection, entry) => " +
    "({...validateApprovedVerse(selection, entry), verse: 1})};\n");
  const changed = {...inputs, serverCore: Buffer.concat([serverCore, wrongVerse])};
  assert.throws(() => evaluateDailyNormalization(changed), /DAILY_DIAGNOSTIC_PAYLOAD_MISMATCH/);
});

test("both production readbacks must exactly match the complete admitted payload", async () => {
  const {evaluateDailyNormalization, verifyDailyReadbacks} = await verifier;
  const inputs = await fixture();
  const result = evaluateDailyNormalization(inputs);
  const {readingId} = result.diagnostic.binding;
  const {planVersion} = JSON.parse(inputs.plan);
  const batch = {planVersion, payloads: {[readingId]: result.payload}};
  assert.doesNotThrow(() => verifyDailyReadbacks(result, result.payload, batch, planVersion));
  const changedSingle = {...result.payload, sources: []};
  const changedBatch = {...batch, payloads: {[readingId]: changedSingle}};
  assert.throws(() => verifyDailyReadbacks(result, changedSingle, batch, planVersion), /SINGLE_PAYLOAD_MISMATCH/);
  assert.throws(() => verifyDailyReadbacks(result, result.payload, changedBatch, planVersion), /BATCH_PAYLOAD_MISMATCH/);
});
