const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const launchScript = 'scripts/run-henry-author-lane.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value) + '\n';
const read = async file => JSON.parse(await readFile(file, 'utf8'));

async function fixture(t) {
  const project = await mkdtemp(path.join(await realpath(tmpdir()), 'henry-fabricated-launch-'));
  t.after(() => rm(project, {recursive: true, force: true}));
  const automation = path.join(project, 'private-content', 'automation');
  const runtimeRoot = path.join(automation, 'mhc-runtime');
  const evidence = path.join(automation, 'henry-author-launch-results');
  const checkerPath = 'henry-author-monitor/fabricated/check-henry-author-gates.mjs';
  const checker = await readFile(path.join(root, 'scripts/check-henry-author-gates.mjs'));
  async function put(file, bytes) {
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, bytes);
    return hash(bytes);
  }
  const launcher = path.join(runtimeRoot, 'launcher.mjs');
  const capture = path.join(project, 'fabricated-invocations.jsonl');
  const launcherSha256 = await put(launcher, `
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(capture)}, JSON.stringify({args: process.argv.slice(2), cwd: process.cwd()}) + '\\n');
    const state = process.argv[4] === 'luna' ? 'awaiting_primary' : 'no_eligible_reading';
    if (process.env.FABRICATED_EMPTY) process.exit(1);
    console.log(JSON.stringify({pipeline: 'mhc-evidence-author/v2', state, action: 'none'}));
  `);
  const sourceRevision = 'a'.repeat(40);
  const manifest = json({fabricated: 'manifest'});
  const manifestSha256 = hash(manifest);
  const release = sourceRevision + '-' + manifestSha256.slice(0, 16);
  await put(path.join(runtimeRoot, 'releases', release, 'manifest.json'), manifest);
  const runtimeConfig = json({fabricated: 'config'});
  const configSha256 = hash(runtimeConfig);
  await put(path.join(runtimeRoot, `config-${configSha256}.json`), runtimeConfig);
  await put(path.join(runtimeRoot, 'current.json'), json({schema_version: 'mhc-native-runtime-pointer/v1',
    source_revision: sourceRevision, release, manifest_sha256: manifestSha256, config_sha256: configSha256}));
  const executable = path.join(project, 'fabricated-codex.exe');
  const executableSha256 = await put(executable, 'FABRICATED CLI');
  const receiptId = 'b'.repeat(64);
  const receiptSha256 = await put(path.join(runtimeRoot, 'author-preflight', 'receipts', receiptId + '.json'),
    json({schema_version: 'mhc-author-preflight/v1', state: 'available', codexExecutable: executable,
      billingRoute: 'existing ChatGPT login; no API-key fallback', executableSha256}));
  const checkerSha256 = await put(path.join(automation, checkerPath), checker);
  const recorderFiles = [['scripts/check-henry-author-gates.mjs', checker],
    ...Array.from({length: 6}, (_, i) => [`scripts/fabricated-${i}.mjs`, '// FABRICATED helper\n'])];
  const recorderManifest = recorderFiles.map(([file, bytes]) => `${hash(bytes)}  ${file}\n`).join('');
  const recorderManifestSha256 = hash(recorderManifest);
  const recorderRoot = path.join(automation, 'henry-author-monitor', recorderManifestSha256);
  await put(path.join(recorderRoot, 'sha256.txt'), recorderManifest);
  for (const [file, bytes] of recorderFiles) await put(path.join(recorderRoot, file), bytes);
  const packageFiles = [launchScript, 'scripts/lib/henry-author-launch-config.mjs', 'scripts/lib/mhc-native-paths.mjs'];
  const bundle = await Promise.all(packageFiles.map(async file => [file, await readFile(path.join(root, file))]));
  const args = lane => ['author-run', '--lane', lane, '--max-readings', '3', '--codex-executable', executable,
    '--preflight-receipt', receiptId, '--preflight-receipt-sha256', receiptSha256];
  const config = {schemaVersion: 'henry-author-launch-config/v1', node: process.execPath, executable,
    receiptId, receiptSha256, runtime: {sourceRevision, manifestSha256, configSha256, launcherSha256},
    bindingChecker: {path: checkerPath, sha256: checkerSha256},
    recorder: {manifestSha256: recorderManifestSha256, sha256: hash(checker)},
    packageSha256: Object.fromEntries(bundle.map(([file, bytes]) => [file, hash(bytes)])),
    argumentsByLane: {henry_primary: args('spark'), henry_recovery: args('luna')}};
  const bundleRoot = path.join(automation, 'henry-author-launch', hash(json(config)));
  await put(path.join(bundleRoot, 'config.json'), json(config));
  for (const [file, bytes] of bundle) await put(path.join(bundleRoot, file), bytes);
  const primary = 'backfill-daily-bible-reader-henry';
  const recovery = 'backfill-daily-bible-reader-henry-luna-fallback';
  for (const id of [primary, recovery]) await mkdir(path.join(project, '.codex', 'automations', id), {recursive: true});
  const fakeHome = path.join(project, 'fake-home.cjs');
  await put(fakeHome, `require('node:os').homedir = () => ${JSON.stringify(project)};
    require('node:module').syncBuiltinESMExports();`);
  function run(lane, additionalEnv) {
    const child = spawnSync(process.execPath, [path.join(bundleRoot, launchScript), lane], {cwd: bundleRoot, encoding: 'utf8',
      env: {...process.env, NODE_OPTIONS: `--require "${fakeHome.split(path.sep).join('/')}"`, ...additionalEnv}});
    assert.ifError(child.error);
    assert.equal(child.stderr, '');
    const result = JSON.parse(child.stdout);
    assert.equal(child.status, result.code ? 1 : 0);
    return result;
  }
  return {project, config, launcher, executable, bundleRoot, capture, evidence, runtimeRoot, automation, run, primary, recovery};
}

test('the short command launches the exact pinned argv once per lane and saves the recorder heartbeat', async t => {
  const f = await fixture(t);
  for (const [lane, id, state] of [['henry_primary', f.primary, 'no_eligible_reading'],
    ['henry_recovery', f.recovery, 'awaiting_primary']]) {
    const result = f.run(lane);
    assert.equal(result.code, null);
    const terminal = await read(result.terminalResultPath);
    assert.equal(path.dirname(path.dirname(result.terminalResultPath)), f.evidence);
    assert.equal(terminal.exit_code, 0);
    assert.equal(JSON.parse(terminal.output).state, state);
    const statusPath = path.join(f.automation, 'henry-author-status', lane + '.json');
    assert.deepEqual(await read(statusPath), result.heartbeat);
    assert.equal(result.heartbeat.lastOutcome, 'no_op');
    assert.match(await readFile(path.join(f.project, '.codex', 'automations', id, 'memory.md'), 'utf8'),
      new RegExp(`HENRY_AUTHOR_GATE ${result.heartbeat.attemptedAt} verified`));
  }
  const rows = (await readFile(f.capture, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows, Object.values(f.config.argumentsByLane).map(args => ({args, cwd: f.project})));
});

test('pin and binding failures stop before dispatch, and a silent launch failure stays uncertain', async t => {
  const f = await fixture(t);
  const lane = 'henry_primary';
  const configPath = path.join(f.bundleRoot, 'config.json');
  const originalConfig = await readFile(configPath);
  await writeFile(configPath, String(originalConfig) + '\n');
  assert.equal(f.run(lane).code, 'HENRY_AUTHOR_LAUNCH_CONFIG_INVALID');
  await writeFile(configPath, originalConfig);
  const originalLauncher = await readFile(f.launcher);
  await writeFile(f.launcher, 'throw Error("FABRICATED altered launcher");');
  const blocked = f.run(lane);
  assert.equal(blocked.code, 'HENRY_AUTHOR_RUNTIME_PIN_INVALID');
  assert.equal(blocked.launchState, 'not_started');
  await writeFile(f.launcher, originalLauncher);
  await writeFile(f.executable, 'FABRICATED different CLI');
  const revoked = f.run(lane);
  assert.equal(revoked.code, 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID');
  assert.equal(revoked.launchState, 'not_started');
  assert.equal(f.run('fabricated_lane').code, 'HENRY_AUTHOR_LANE_INVALID');
  await assert.rejects(readFile(f.capture), {code: 'ENOENT'});
  await writeFile(f.executable, 'FABRICATED CLI');
  const uncertain = f.run(lane, {FABRICATED_EMPTY: '1'});
  assert.equal(uncertain.code, 'HENRY_AUTHOR_LAUNCH_RESULT_MISSING');
  assert.equal(uncertain.launchState, 'uncertain');
  assert.equal((await read(uncertain.terminalResultPath)).child.exitCode, 1);
  assert.equal((await readFile(f.capture, 'utf8')).trim().split('\n').length, 1);
});

test('the manager requires both prompts and the fallback catch-up to use the same pinned short launch', async t => {
  const f = await fixture(t);
  const { currentAuthorBindingError } = await import('../scripts/check-henry-author-gates.mjs');
  const schedulerPath = path.join(f.project, 'fabricated-scheduler.db');
  const db = new DatabaseSync(schedulerPath);
  db.exec('CREATE TABLE automations (id TEXT PRIMARY KEY, prompt TEXT NOT NULL)');
  const set = db.prepare('INSERT OR REPLACE INTO automations VALUES (?, ?)');
  const primary = `& '${f.config.node}' './${launchScript}' 'henry_primary'`;
  const fallback = `& '${f.config.node}' './${launchScript}' 'henry_recovery'`;
  const prompt = (...commands) => [`Henry launcher workdir: ${f.bundleRoot}`, ...commands,
    'The following earlier instructions retain their unchanged safety, ownership and scope rules.'].join('\n');
  const check = () => currentAuthorBindingError({schedulerPath, runtimeRoot: f.runtimeRoot, executable: f.executable});
  try {
    set.run(f.primary, prompt(primary));
    set.run(f.recovery, prompt(primary, fallback));
    assert.equal(await check(), null);
    set.run(f.recovery, prompt(fallback, fallback));
    assert.equal(await check(), 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID');
    set.run(f.recovery, prompt(primary, fallback));
    await writeFile(path.join(f.bundleRoot, launchScript), '// FABRICATED wrong launch package');
    assert.equal(await check(), 'V2_TRANSPORT_PREFLIGHT_RECEIPT_INVALID');
  } finally {
    db.close();
  }
});
