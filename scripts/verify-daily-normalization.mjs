import {createHash} from "node:crypto";
import {readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {isDeepStrictEqual, parseArgs, TextDecoder} from "node:util";
import {runInNewContext} from "node:vm";
import {assertSchemaValid} from "./lib/schema-validator.mjs";

const builderBlob = "ed6cf972da8448dd776a665f351caae66842ab7b";
const builderSha256 = "9c5de4d18a174e6ad9086e1b99425b0502b7a24a91463fe1a40afe5466cada4c";
const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
const json = bytes => JSON.parse(decoder.decode(bytes));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const same = isDeepStrictEqual;
const inputNames = ["work-order", "review", "bundle", "markdown", "metadata", "registry", "plan", "builder"];
const workOrderSchema = json(await readFile(new URL("../schemas/rolling-study-work-order.schema.json", import.meta.url)));
const serverCorePath = new URL("../app/shared/server-core.js", import.meta.url);

function requireCheck(condition, code) {
  if (!condition) throw new Error(code);
}

export function gitBlobId(bytes) {
  return createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}

function inspectInputs(inputs) {
  const digests = Object.fromEntries(Object.entries(inputs).map(([name, bytes]) => [name, sha256(bytes)]));
  requireCheck(gitBlobId(inputs.builder) === builderBlob && digests.builder === builderSha256,
    "DAILY_DIAGNOSTIC_BUILDER_MISMATCH");

  const order = assertSchemaValid(json(inputs["work-order"]), workOrderSchema, {label: "Daily work order"});
  const {reading, workOrderId} = order;
  requireCheck(order.action === "prepare_publish" && reading &&
    ["chapter", "book_intro"].includes(reading.kind) && /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/.test(reading.readingId),
  "DAILY_DIAGNOSTIC_WORK_ORDER_REQUIRED");

  const {readingId} = reading;
  const review = json(inputs.review);
  const bundle = json(inputs.bundle);
  for (const evidence of [review, bundle]) {
    requireCheck(evidence.workOrderId === workOrderId && evidence.readingId === readingId,
      "DAILY_DIAGNOSTIC_REVIEW_BINDING_MISMATCH");
    requireCheck(evidence.markdownSha256 === digests.markdown && evidence.metadataSha256 === digests.metadata,
      "DAILY_DIAGNOSTIC_REVIEW_BYTES_CHANGED");
  }
  requireCheck(review.primaryDirectReview === true && review.sourceClaimsChecked === true &&
    review.rightsAndCitationsChecked === true && review.noScriptureStored === true,
  "DAILY_DIAGNOSTIC_PRIMARY_REVIEW_REQUIRED");
  requireCheck(bundle.sourceValidationPassed === true && bundle.strictUnfilteredPrivateValidationPassed === true &&
    bundle.fullCheckExit === 0 && bundle.freshness?.current === true && Array.isArray(bundle.files),
  "DAILY_DIAGNOSTIC_VALIDATED_BUNDLE_REQUIRED");

  for (const [role, name] of [["content", "markdown"], ["metadata", "metadata"], ["registry", "registry"], ["plan", "plan"]]) {
    const matches = bundle.files.filter(file => file.role === role);
    requireCheck(matches.length === 1 && matches[0].sha256 === digests[name] && matches[0].bytes === inputs[name].length,
      "DAILY_DIAGNOSTIC_BUNDLE_BYTES_CHANGED:" + role);
  }

  const plan = json(inputs.plan);
  const entries = plan.entries?.filter(entry => entry.readingId === readingId);
  requireCheck(plan.planVersion === order.planVersion && entries?.length === 1 && same(entries[0], reading),
    "DAILY_DIAGNOSTIC_PLAN_READING_MISMATCH");

  const metadata = json(inputs.metadata);
  requireCheck(metadata.readingId === readingId && metadata.generation?.contentHash === digests.markdown,
    "DAILY_DIAGNOSTIC_METADATA_MISMATCH");
  return {
    binding: {workOrderId, readingId, builderBlob, sha256: digests},
    reading, plan, metadata, registry: json(inputs.registry), markdown: decoder.decode(inputs.markdown)
  };
}

function reconstructCommentary(metadata, markdown) {
  const normalizeTitle = title => String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n").filter(line => !/^#\s+/.test(line.trim()));
  const headings = lines.flatMap((line, index) => {
    const heading = /^##\s+(.+)$/.exec(line.trim());
    return heading ? [{index, title: normalizeTitle(heading[1])}] : [];
  });
  const sectionsByTitle = new Map(headings.map(({index, title}, offset) => [
    title, lines.slice(index + 1, headings[offset + 1]?.index).join("\n").trim()
  ]));

  const commentary = structuredClone(metadata);
  commentary.sections ??= [];
  for (const section of commentary.sections) {
    const replacement = sectionsByTitle.get(normalizeTitle(section.title));
    if (replacement) section.markdown = replacement;
  }
  const overview = sectionsByTitle.get("brief-overview");
  if (overview) commentary.overview = overview;
  const deepStudy = sectionsByTitle.get("comprehensive-synthesis");
  if (deepStudy && commentary.comprehensiveSynthesis) commentary.comprehensiveSynthesis.markdown = deepStudy;

  const paragraphs = metadata.commentarySummary?.paragraphs;
  if (!metadata.keyInsights?.length && paragraphs) {
    commentary.keyInsights = paragraphs.length ? [{
      insightId: "commentary-summary-compat",
      title: "Commentary summary",
      markdown: paragraphs.map(paragraph => paragraph.markdown).join("\n\n"),
      sourceIds: [...new Set(paragraphs.flatMap(paragraph => paragraph.sourceIds ?? []))]
    }] : [];
  }
  return commentary;
}

function reconstructSources(commentary, registry) {
  const byId = new Map();
  requireCheck(registry.schemaVersion === "source-registry/v1" && Array.isArray(registry.sources),
    "DAILY_DIAGNOSTIC_INVALID_REGISTRY");
  for (const source of registry.sources) {
    requireCheck(source?.sourceId && !byId.has(source.sourceId), "DAILY_DIAGNOSTIC_INVALID_REGISTRY");
    byId.set(source.sourceId, source);
  }
  const fields = [
    commentary.dailyIntroduction, ...(commentary.commentarySummary?.paragraphs ?? []),
    commentary.practicalTakeaway, commentary.comprehensiveSynthesis, ...commentary.sections, ...(commentary.claims ?? [])
  ];
  const sourceIds = new Set(fields.flatMap(field => field?.sourceIds ?? []));
  if (commentary.henrySourceLink?.sourceId) sourceIds.add(commentary.henrySourceLink.sourceId);
  return [...sourceIds].map(id => {
    const source = byId.get(id);
    requireCheck(["consulted", "included"].includes(source?.summaryUseStatus), "DAILY_DIAGNOSTIC_INELIGIBLE_SOURCE");
    return source;
  });
}

function runProductionBuilder(inputs, {plan, registry, reading, markdown}) {
  const readingId = reading.readingId;
  // These local pointers exist only to route reads to the approved bytes.
  const manifest = {
    schemaVersion: "private-manifest/v1",
    appConfigFileId: "local-app-config", planFileId: "local-reading-plan", sourceRegistryFileId: "local-source-registry",
    readings: {[readingId]: {contentFileId: "local-reviewed-content", metadataFileId: "local-reviewed-metadata"}}
  };
  const context = {manifest, plan, registry, readingId, markdown, metadataText: decoder.decode(inputs.metadata)};
  runInNewContext(decoder.decode(inputs.serverCore) + "\n" + decoder.decode(inputs.builder) + "\n" + [
    "dbrReadTextFile_ = (id) => {",
    "  if (id !== 'local-reviewed-content') throw new Error('DAILY_DIAGNOSTIC_UNEXPECTED_FILE');",
    "  return markdown;",
    "};",
    "dbrReadJsonFile_ = (id) => {",
    "  if (id !== 'local-reviewed-metadata') throw new Error('DAILY_DIAGNOSTIC_UNEXPECTED_FILE');",
    "  return JSON.parse(metadataText);",
    "};",
    "globalThis.result = JSON.stringify({",
    "  payload: dbrBuildReadingPayload_({plan, manifest}, registry, readingId),",
    "  legacyCommentary: dbrMergeCommentaryMarkdown_(JSON.parse(metadataText), markdown)",
    "});"
  ].join("\n"), context, {timeout: 5000, filename: "pinned-daily-builder.vm"});
  return JSON.parse(context.result);
}

export function evaluateDailyNormalization(inputs, existingDiagnostic) {
  const inspected = inspectInputs(inputs);
  const {binding, reading, metadata, registry, markdown} = inspected;
  if (existingDiagnostic !== undefined) {
    requireCheck(same(existingDiagnostic?.binding, binding), "DAILY_DIAGNOSTIC_STALE_BINDING");
  }

  const legacy = reconstructCommentary(metadata, markdown);
  const commentary = {...legacy};
  // A chapter's approved reference is exact. The production builder also
  // checks that the selection is inside the authorized plan passage.
  if (reading.kind === "book_intro" && legacy.verseOfTheDay === undefined) commentary.verseOfTheDay = null;
  const expected = {commentary, sources: reconstructSources(commentary, registry)};
  const {payload, legacyCommentary} = runProductionBuilder(inputs, inspected);
  requireCheck(same(payload, expected) && same(legacyCommentary, legacy), "DAILY_DIAGNOSTIC_PAYLOAD_MISMATCH");

  const diagnostic = {
    schemaVersion: "daily-normalization-diagnostic/v1",
    binding,
    payloadSha256: sha256(JSON.stringify(payload)),
    differencePaths: same(legacy.verseOfTheDay, commentary.verseOfTheDay) ? [] : ["/verseOfTheDay"]
  };
  if (existingDiagnostic !== undefined) {
    requireCheck(same(existingDiagnostic, diagnostic), "DAILY_DIAGNOSTIC_RECORD_MISMATCH");
  }
  return {diagnostic, payload};
}

export function verifyDailyReadbacks(result, single, batch, planVersion) {
  const {payload, diagnostic: {binding: {readingId}}} = result;
  requireCheck(same(single, payload), "DAILY_DIAGNOSTIC_SINGLE_PAYLOAD_MISMATCH");
  requireCheck(batch?.planVersion === planVersion && same(batch.payloads, {[readingId]: payload}),
    "DAILY_DIAGNOSTIC_BATCH_PAYLOAD_MISMATCH");
}

async function main() {
  const optionNames = [...inputNames, "diagnostic", "single", "batch"];
  const {values, positionals} = parseArgs({
    options: Object.fromEntries(optionNames.map(name => [name, {type: "string"}])),
    allowPositionals: true
  });
  const [mode] = positionals;
  const needsReadbacks = mode === "verify-live";
  requireCheck(positionals.length === 1 && ["diagnose", "admit", "verify-live"].includes(mode) &&
    [...inputNames, "diagnostic"].every(name => values[name]) &&
    (needsReadbacks ? values.single && values.batch : !values.single && !values.batch),
  "Usage: verify-daily-normalization.mjs <diagnose|admit|verify-live> " +
    inputNames.map(name => "--" + name + " FILE").join(" ") +
    " --diagnostic FILE [--single FILE --batch FILE]");

  const files = await Promise.all(inputNames.map(async name => [name, await readFile(values[name])]));
  const inputs = {...Object.fromEntries(files), serverCore: await readFile(serverCorePath)};
  const prior = mode === "diagnose" ? undefined : json(await readFile(values.diagnostic));
  const result = evaluateDailyNormalization(inputs, prior);
  if (mode === "diagnose") {
    await writeFile(values.diagnostic, JSON.stringify(result.diagnostic, null, 2) + "\n", {flag: "wx"});
  } else if (needsReadbacks) {
    const [single, batch] = await Promise.all([values.single, values.batch].map(async file => json(await readFile(file))));
    verifyDailyReadbacks(result, single, batch, json(inputs.plan).planVersion);
  }
  process.stdout.write(JSON.stringify({mode, ...result.diagnostic}) + "\n");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main().catch(error => {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  });
}
