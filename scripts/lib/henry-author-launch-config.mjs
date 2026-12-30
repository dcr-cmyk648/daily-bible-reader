import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { assertCanonicalPath } from './mhc-native-paths.mjs';

export const authorLanes = {henry_primary: 'spark', henry_recovery: 'luna'};
export const launchScript = 'scripts/run-henry-author-lane.mjs';
export const fixedMonitorFiles = Object.freeze([
  'app/frontend/app.js',
  'app/shared/server-core.js',
  'scripts/check-henry-author-gates.mjs',
  'scripts/check-henry-primary-slot.mjs',
  'scripts/henry-author.mjs',
  'scripts/prepare-service-status.mjs',
  'scripts/lib/henry-author-launch-config.mjs',
  'scripts/lib/live-horizon-health.mjs',
  'scripts/lib/mhc-native-paths.mjs',
  'scripts/lib/preparation-status.mjs',
  'scripts/lib/service-buffer.mjs'
]);
const digestPattern = /^[a-f0-9]{64}$/;
const relativeFile = /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9._-]+$/;
const packageFiles = [launchScript, 'scripts/lib/henry-author-launch-config.mjs', 'scripts/lib/mhc-native-paths.mjs'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function readPinned(root, file, sha, code) {
  try {
    await assertCanonicalPath(root, file);
    if (!(await lstat(file)).isFile() || !digestPattern.test(sha)) throw Error();
    const bytes = await readFile(file);
    if (digest(bytes) !== sha) throw Error();
    return bytes;
  } catch {
    throw Error(code);
  }
}

export async function loadHenryAuthorLaunch(bundleRoot) {
  const automationRoot = path.resolve(bundleRoot, '../..');
  const projectRoot = path.resolve(automationRoot, '../..');
  const runtimeRoot = path.join(automationRoot, 'mhc-runtime');
  const badConfig = 'HENRY_AUTHOR_LAUNCH_CONFIG_INVALID';
  if (path.dirname(bundleRoot) !== path.join(automationRoot, 'henry-author-launch') ||
      path.join(projectRoot, 'private-content', 'automation') !== automationRoot) throw Error(badConfig);
  const bytes = await readPinned(automationRoot, path.join(bundleRoot, 'config.json'), path.basename(bundleRoot), badConfig);
  let config;
  try {
    config = JSON.parse(bytes);
    const {node, executable, receiptId, receiptSha256, argumentsByLane, runtime, packageSha256} = config;
    if (config.schemaVersion !== 'henry-author-launch-config/v1' ||
        !path.isAbsolute(node) || !path.isAbsolute(executable) ||
        ![receiptId, receiptSha256, runtime.manifestSha256, runtime.configSha256].every(value => digestPattern.test(value)) ||
        !/^[a-f0-9]{40}$/.test(runtime.sourceRevision) ||
        !packageFiles.every(file => digestPattern.test(packageSha256[file])) ||
        !Object.entries(authorLanes).every(([lane, nativeLane]) => JSON.stringify(argumentsByLane[lane]) === JSON.stringify([
          'author-run', '--lane', nativeLane, '--max-readings', '3', '--codex-executable', executable,
          '--preflight-receipt', receiptId, '--preflight-receipt-sha256', receiptSha256
        ]))) throw Error();
  } catch {
    throw Error(badConfig);
  }
  await Promise.all(packageFiles.map(file => readPinned(bundleRoot, path.join(bundleRoot, file),
    config.packageSha256[file], 'HENRY_AUTHOR_LAUNCH_PACKAGE_PIN_INVALID')));
  return {...config, automationRoot, projectRoot, runtimeRoot,
    launcher: path.join(runtimeRoot, 'launcher.mjs'),
    receiptPath: path.join(runtimeRoot, 'author-preflight', 'receipts', config.receiptId + '.json')};
}

export async function verifyHenryAuthorRuntime(config,{verifyRelease=false}={}) {
  const code = 'HENRY_AUTHOR_RUNTIME_PIN_INVALID';
  const {runtimeRoot, runtime, launcher} = config;
  try {
    const pointerPath = await assertCanonicalPath(runtimeRoot, path.join(runtimeRoot, 'current.json'));
    const pointer = JSON.parse(await readFile(pointerPath));
    const release = runtime.sourceRevision + '-' + runtime.manifestSha256.slice(0, 16);
    if (pointer.schema_version !== 'mhc-native-runtime-pointer/v1' || pointer.source_revision !== runtime.sourceRevision ||
        pointer.release !== release || pointer.manifest_sha256 !== runtime.manifestSha256 ||
        pointer.config_sha256 !== runtime.configSha256) throw Error();
    const releaseRoot = path.join(runtimeRoot,'releases',release);
    const [,manifestBytes] = await Promise.all([
      readPinned(runtimeRoot, launcher, runtime.launcherSha256, code),
      readPinned(runtimeRoot, path.join(releaseRoot,'manifest.json'), runtime.manifestSha256, code),
      readPinned(runtimeRoot, path.join(runtimeRoot, `config-${runtime.configSha256}.json`), runtime.configSha256, code)
    ]);
    if (verifyRelease) {
      const manifest = JSON.parse(manifestBytes);
      const files = new Map(manifest.files.map(file=>[file.path,file]));
      if (manifest.schema_version !== 'mhc-native-runtime-manifest/v1' || manifest.source_revision !== runtime.sourceRevision ||
          files.size !== manifest.files.length || files.get('scripts/mhc-native-runtime-launcher.mjs')?.sha256 !== runtime.launcherSha256) throw Error(code);
      for (const [name,entry] of files) {
        if (!relativeFile.test(name) || name.split('/').some(part=>part==='.' || part==='..')) throw Error(code);
        const bytes = await readPinned(releaseRoot,path.join(releaseRoot,name),entry.sha256,code);
        if (bytes.length !== entry.bytes) throw Error(code);
      }
    }
  } catch {
    throw Error(code);
  }
}

export async function verifyHenryAuthorChecker({automationRoot, bindingChecker}) {
  const code = 'HENRY_AUTHOR_BINDING_CHECKER_PIN_INVALID';
  if (!relativeFile.test(bindingChecker?.path) || !bindingChecker.path.startsWith('henry-author-monitor/') ||
      path.basename(bindingChecker.path) !== 'check-henry-author-gates.mjs') throw Error(code);
  const file = path.join(automationRoot, bindingChecker.path);
  await readPinned(automationRoot, file, bindingChecker.sha256, code);
  return file;
}

export async function verifyHenryAuthorRecorder({automationRoot, recorder},{fixed=false}={}) {
  const code = 'HENRY_AUTHOR_RECORDER_PIN_INVALID';
  if (!digestPattern.test(recorder?.manifestSha256)) throw Error(code);
  const root = path.join(automationRoot, 'henry-author-monitor', recorder.manifestSha256);
  const bytes = await readPinned(automationRoot, path.join(root, 'sha256.txt'), recorder.manifestSha256, code);
  const entries = bytes.toString('utf8').trimEnd().split(/\r?\n/).map(line => line.split('  '));
  const files = new Map(entries.map(([sha, file]) => [file, sha]));
  const entry = 'scripts/check-henry-author-gates.mjs';
  const expectedSize = fixed ? fixedMonitorFiles.length : 7;
  if (files.size !== expectedSize || entries.length !== expectedSize || files.get(entry) !== recorder.sha256 ||
      fixed && !fixedMonitorFiles.every(file => files.has(file)) ||
      entries.some(parts => parts.length !== 2 || !relativeFile.test(parts[1]) ||
        parts[1].split('/').some(part=>part==='.' || part==='..'))) throw Error(code);
  await Promise.all([...files].map(([file, sha]) => readPinned(root, path.join(root, file), sha, code)));
  if (fixed) {
    try {
      await verifyMonitorTree(root, [...fixedMonitorFiles, 'sha256.txt']);
    } catch {
      throw Error(code);
    }
  }
  return path.join(root, entry);
}

async function verifyMonitorTree(root, expected) {
  const names = new Set(expected.map(file => file.split('/')[0]));
  const entries = await readdir(root, {withFileTypes: true});
  if (entries.length !== names.size) throw Error();
  for (const entry of entries) {
    if (!names.has(entry.name)) throw Error();
    const children = expected.filter(file => file.startsWith(entry.name + '/'));
    if (children.length) {
      if (!entry.isDirectory()) throw Error();
      await verifyMonitorTree(path.join(root, entry.name), children.map(file => file.slice(entry.name.length + 1)));
    } else if (!entry.isFile()) throw Error();
  }
}
