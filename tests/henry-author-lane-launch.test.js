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
const fixedEntry = 'scripts/henry-author.mjs';
const monitorEntries = ['scripts/check-henry-author-gates.mjs', 'scripts/check-henry-primary-slot.mjs',
  'scripts/prepare-service-status.mjs', fixedEntry];
const launchConfig = () => import('../scripts/lib/henry-author-launch-config.mjs');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value) + '\n';
const read = async file => JSON.parse(await readFile(file, 'utf8'));

async function fixture(t,{fixed=false}={}) {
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
  const releaseLauncher = 'scripts/mhc-native-runtime-launcher.mjs';
  const launcherBytes = await readFile(launcher);
  const manifest = fixed ? json({schema_version:'mhc-native-runtime-manifest/v1',source_revision:sourceRevision,
    files:[{path:releaseLauncher,sha256:launcherSha256,bytes:launcherBytes.length}]}) : json({fabricated:'manifest'});
  const manifestSha256 = hash(manifest);
  const release = sourceRevision + '-' + manifestSha256.slice(0, 16);
  await put(path.join(runtimeRoot, 'releases', release, 'manifest.json'), manifest);
  if (fixed) await put(path.join(runtimeRoot,'releases',release,releaseLauncher),launcherBytes);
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
  const entry = await readFile(path.join(root,fixedEntry));
  const recorderFiles = fixed
    ? await Promise.all((await launchConfig()).fixedMonitorFiles.map(async file => [file, await readFile(path.join(root, file))]))
    : [['scripts/check-henry-author-gates.mjs', checker],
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
    bindingChecker: {path: fixed ? `henry-author-monitor/${recorderManifestSha256}/scripts/check-henry-author-gates.mjs` : checkerPath, sha256: checkerSha256},
    recorder: {manifestSha256: recorderManifestSha256, sha256: hash(checker)},
    packageSha256: Object.fromEntries(bundle.map(([file, bytes]) => [file, hash(bytes)])),
    argumentsByLane: {henry_primary: args('spark'), henry_recovery: args('luna')}};
  const bundleRoot = path.join(automation, 'henry-author-launch', hash(json(config)));
  await put(path.join(bundleRoot, 'config.json'), json(config));
  for (const [file, bytes] of bundle) await put(path.join(bundleRoot, file), bytes);
  const pin = path.join(path.dirname(bundleRoot),'current.json');
  if (fixed) {
    await put(path.join(project,fixedEntry),entry);
    await put(pin,json({schemaVersion:'henry-author-launch-pin/v1',bundleSha256:path.basename(bundleRoot),entrySha256:hash(entry)}));
  }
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
  function runFixed(args, cwd=project) {
    const child=spawnSync(process.execPath,[path.join(project,fixedEntry),...args],{cwd,encoding:'utf8',
      env:{...process.env,NODE_OPTIONS:`--require "${fakeHome.split(path.sep).join('/')}"`}});
    assert.ifError(child.error);
    assert.equal(child.stderr,'');
    const result=JSON.parse(child.stdout);
    assert.equal(child.status,result.code?1:0);
    return result;
  }
  return {project, config, launcher, executable, bundleRoot, capture, evidence, runtimeRoot, automation, run, runFixed,
    primary, recovery, pin, recorderRoot, releaseFile:path.join(runtimeRoot,'releases',release,releaseLauncher)};
}

test('the fixed roster is exactly the four monitor entries and their relative imports', async () => {
  const {fixedMonitorFiles} = await launchConfig();
  const closure = new Set(monitorEntries);
  for (const file of closure) {
    const source = await readFile(path.join(root, file), 'utf8');
    const imports = source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*)['"](\.[^'"]+)['"]/g);
    for (const [, relative] of imports) closure.add(path.posix.normalize(path.posix.join(path.posix.dirname(file), relative)));
  }
  assert.deepEqual([...fixedMonitorFiles].sort(), [...closure].sort());
});

test('all four real monitor entries run from the built monitor', async t => {
  const f = await fixture(t, {fixed: true});
  const home = path.join(f.project, '.codex');
  await mkdir(path.join(home, 'sqlite'));
  const db = new DatabaseSync(path.join(home, 'sqlite/codex.db'));
  db.exec('CREATE TABLE automations (id TEXT, status TEXT, rrule TEXT, last_run_at INTEGER, next_run_at INTEGER);' +
    'CREATE TABLE automation_runs (automation_id TEXT, thread_id TEXT, status TEXT, created_at INTEGER)');
  db.close();
  for (const id of [f.primary, f.recovery]) {
    await writeFile(path.join(home, 'automations', id, 'memory.md'), '');
  }
  await writeFile(path.join(f.project, 'private-content/private-manifest.json'), json({readings: {}}));
  const [gates, slot, status, entry] = monitorEntries;
  const run = (file, args, cwd = f.project) => {
    const result = spawnSync(process.execPath, [path.join(f.recorderRoot, file), ...args],
      {cwd, encoding: 'utf8', env: {...process.env, HENRY_CODEX_HOME: home}});
    assert.ifError(result.error);
    return result;
  };
  assert.equal(run(gates, ['--read-gates']).status, 0);
  assert.equal(run(slot, ['--desktop']).status, 0);
  const staged = run(status, ['running', 'FABRICATED monitor check']);
  assert.equal(staged.status, 0, staged.stderr);
  assert.equal(JSON.parse(staged.stdout).candidatePrepared, true);
  const unpinned = run(entry, ['--check'], f.recorderRoot);
  assert.equal(unpinned.status, 1);
  assert.equal(JSON.parse(unpinned.stdout).code, 'HENRY_AUTHOR_LAUNCH_PIN_INVALID');
});

test('fixed verification refuses extra, altered and missing monitor files', async t => {
  const f = await fixture(t, {fixed: true});
  const {verifyHenryAuthorRecorder} = await launchConfig();
  const verify = () => verifyHenryAuthorRecorder({...f.config, automationRoot: f.automation}, {fixed: true});
  const invalid = {message: 'HENRY_AUTHOR_RECORDER_PIN_INVALID'};
  const extra = path.join(f.recorderRoot, 'scripts', 'fabricated-extra.mjs');
  await verify();
  await writeFile(extra, '// FABRICATED');
  await assert.rejects(verify, invalid);
  await rm(extra);
  const helper = path.join(f.recorderRoot, 'scripts/lib/service-buffer.mjs');
  await writeFile(helper, '// FABRICATED changed helper');
  await assert.rejects(verify, invalid);
  await rm(helper);
  await assert.rejects(verify, invalid);
});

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

test('the fixed project-root entry and read-only monitor reject mistyped paths and changed pins before launch',async t=>{
  const f=await fixture(t,{fixed:true});
  const {currentAuthorBindingError}=await import('../scripts/check-henry-author-gates.mjs');
  const schedulerPath=path.join(f.project,'fabricated-scheduler.db');
  const db=new DatabaseSync(schedulerPath);
  db.exec('CREATE TABLE automations (id TEXT PRIMARY KEY, prompt TEXT NOT NULL)');
  const set=db.prepare('INSERT OR REPLACE INTO automations VALUES (?, ?)');
  const primary=`& '${f.config.node}' './${fixedEntry}' 'henry_primary'`;
  const fallback=`& '${f.config.node}' './${fixedEntry}' 'henry_recovery'`;
  const prompt=(workdir,...commands)=>[`Henry launcher project root: ${workdir}`,...commands,
    'The following earlier instructions retain their unchanged safety, ownership and scope rules.'].join('\n');
  const check=()=>currentAuthorBindingError({schedulerPath,runtimeRoot:f.runtimeRoot,executable:f.executable});
  try {
    set.run(f.primary,prompt(f.project,primary));
    set.run(f.recovery,prompt(f.project,primary,fallback));
    assert.equal(await check(),null);
    assert.equal(f.runFixed(['--check']).code,null);
    assert.equal(f.runFixed(['henry_primary'],f.bundleRoot).code,'HENRY_AUTHOR_LAUNCH_PATH_INVALID');
    set.run(f.primary,prompt(f.project,primary.replace('henry-author.mjs','henry-authr.mjs')));
    assert.equal(await check(),'HENRY_AUTHOR_LAUNCH_PATH_INVALID');
    set.run(f.primary,prompt(path.join(f.project,'duplicate'),primary));
    assert.equal(await check(),'HENRY_AUTHOR_LAUNCH_PATH_INVALID');
    set.run(f.primary,prompt(f.project,primary));
    const pin=await read(f.pin);
    await writeFile(f.pin,json({...pin,bundleSha256:'c'.repeat(64)}));
    assert.equal(f.runFixed(['henry_primary']).code,'HENRY_AUTHOR_LAUNCH_CONFIG_INVALID');
    assert.equal(await check(),'HENRY_AUTHOR_LAUNCH_CONFIG_INVALID');
    await writeFile(f.pin,json(pin));
    const bytes=await readFile(f.releaseFile);
    await writeFile(f.releaseFile,Buffer.concat([bytes,Buffer.from('\n')]));
    assert.equal(f.runFixed(['henry_primary']).code,'HENRY_AUTHOR_RUNTIME_PIN_INVALID');
    assert.equal(await check(),'HENRY_AUTHOR_RUNTIME_PIN_INVALID');
    await assert.rejects(readFile(f.capture),{code:'ENOENT'});
    await writeFile(f.releaseFile,bytes);
    assert.equal(f.runFixed(['henry_primary']).heartbeat.lastOutcome,'no_op');
    assert.equal(f.runFixed(['henry_recovery']).heartbeat.lastOutcome,'no_op');
    const invocations=(await readFile(f.capture,'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(invocations,Object.values(f.config.argumentsByLane).map(args=>({args,cwd:f.project})));
  } finally {db.close();}
});

test('the fixed recorder writes exact timeout and denial receipts and requires the matching owner decision',async t=>{
  const f=await fixture(t,{fixed:true});
  const lane='henry_recovery';
  const originalManifest=json({readings:{'FABRICATED-READING':{metadataFileId:'FABRICATED_POINTER'}}});
  const manifestPath=path.join(f.project,'private-content','private-manifest.json');
  const stage=async result=>{
    const cli=spawnSync(process.execPath,[path.join(root,'scripts/prepare-service-status.mjs'),'running',
      'FABRICATED author heartbeat','', '--heartbeat',result.receiptPath],{cwd:f.project,encoding:'utf8'});
    assert.ifError(cli.error);
    assert.equal(cli.status,0,cli.stderr);
    assert.equal(JSON.parse(cli.stdout).published,false);
    const candidate=await read(path.join(f.automation,'staging','service-status','manifest-candidate.json'));
    assert.deepEqual(candidate.readings,JSON.parse(originalManifest).readings);
    assert.equal(await readFile(manifestPath,'utf8'),originalManifest);
    return candidate.preparationStatus;
  };
  await writeFile(manifestPath,originalManifest);
  const timeout=f.runFixed(['--record-approval',lane,'timeout']);
  assert.equal(timeout.receipt.lastErrorCode,'HENRY_AUTHOR_APPROVAL_TIMEOUT');
  assert.equal(timeout.receipt.approval,undefined);
  assert.equal((await stage(timeout)).state,'blocked');
  const denied=f.runFixed(['--record-approval',lane,'denied']);
  assert.equal(denied.receipt.lastErrorCode,'HENRY_AUTHOR_APPROVAL_DENIED');
  const date=denied.receipt.attemptedAt;
  assert.equal(date,new Date(date).toISOString());
  assert.deepEqual(denied.receipt.approval,{deniedAt:date});
  assert.deepEqual(await read(denied.receiptPath),denied.receipt);
  assert.equal((await stage(denied)).state,'approval_required');
  assert.equal(f.runFixed([lane]).code,'HENRY_AUTHOR_OWNER_DECISION_REQUIRED');
  const laterTimeout=f.runFixed(['--record-approval',lane,'timeout']);
  assert.deepEqual(laterTimeout.receipt.approval,denied.receipt.approval);
  assert.equal(f.runFixed([lane]).code,'HENRY_AUTHOR_OWNER_DECISION_REQUIRED');
  assert.equal(f.runFixed(['--record-owner-decision',lane,timeout.receipt.attemptedAt,'approved','FABRICATED-reference']).code,
    'HENRY_AUTHOR_OWNER_DECISION_INVALID');
  await assert.rejects(readFile(f.capture),{code:'ENOENT'});
  const decision=f.runFixed(['--record-owner-decision',lane,date,'approved','FABRICATED-owner-reply']);
  assert.deepEqual(decision.receipt.approval,{deniedAt:date,decision:'approved',decidedAt:decision.receipt.attemptedAt});
  const completed=f.runFixed([lane]);
  assert.equal(completed.heartbeat.lastOutcome,'no_op');
  assert.deepEqual(completed.heartbeat.approval,decision.receipt.approval);
});
