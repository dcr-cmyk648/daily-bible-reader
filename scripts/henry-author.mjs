#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const fixedEntry = 'scripts/henry-author.mjs';
export const fixedWorkdir = 'Henry launcher project root:';
const launchRoot = 'private-content/automation/henry-author-launch';
const pinFile = `${launchRoot}/current.json`;
const launcher = 'scripts/run-henry-author-lane.mjs';
const packageFiles = [launcher,'scripts/lib/henry-author-launch-config.mjs','scripts/lib/mhc-native-paths.mjs'];
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function readRegular(file) {
  if (!(await lstat(file)).isFile() || await realpath(file) !== file) throw Error('HENRY_AUTHOR_LAUNCH_PATH_INVALID');
  return readFile(file);
}

// This dependency-free entry authenticates the bundle before importing code from it.
// The manager independently validates the same pin and the saved task commands.
export async function loadFixedAuthorBundle(projectRoot,{monitor=false}={}) {
  let pin;
  try {
    pin = JSON.parse(await readRegular(path.join(projectRoot,pinFile)));
    if (pin.schemaVersion !== 'henry-author-launch-pin/v1' ||
        Object.keys(pin).length !== 3 || !isHash(pin.bundleSha256) || !isHash(pin.entrySha256)) throw Error();
  } catch {
    throw Error('HENRY_AUTHOR_LAUNCH_PIN_INVALID');
  }
  const entryBytes = await readRegular(path.join(projectRoot,fixedEntry)).catch(() => {
    throw Error('HENRY_AUTHOR_LAUNCH_PATH_INVALID');
  });
  if (digest(entryBytes) !== pin.entrySha256) throw Error('HENRY_AUTHOR_LAUNCH_PIN_INVALID');
  if (monitor && digest(await readFile(fileURLToPath(import.meta.url))) !== pin.entrySha256) {
    throw Error('HENRY_AUTHOR_LAUNCH_PIN_INVALID');
  }
  const bundleRoot = path.join(projectRoot,launchRoot,pin.bundleSha256);
  let config;
  try {
    const bytes = await readRegular(path.join(bundleRoot,'config.json'));
    if (digest(bytes) !== pin.bundleSha256) throw Error();
    config = JSON.parse(bytes);
  } catch {
    throw Error('HENRY_AUTHOR_LAUNCH_CONFIG_INVALID');
  }
  for (const file of packageFiles) {
    try {
      if (digest(await readRegular(path.join(bundleRoot,file))) !== config.packageSha256[file]) throw Error();
    } catch {
      throw Error('HENRY_AUTHOR_LAUNCH_PACKAGE_PIN_INVALID');
    }
  }
  return {bundleRoot, launcherPath:path.join(bundleRoot,launcher)};
}

async function main() {
  const projectRoot = process.cwd();
  if (path.join(projectRoot,fixedEntry) !== fileURLToPath(import.meta.url) || await realpath(projectRoot) !== projectRoot) {
    throw Error('HENRY_AUTHOR_LAUNCH_PATH_INVALID');
  }
  const {bundleRoot,launcherPath} = await loadFixedAuthorBundle(projectRoot);
  const {runFixedHenryCommand} = await import(pathToFileURL(launcherPath).href);
  return runFixedHenryCommand(bundleRoot,process.argv.slice(2));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result;
  try {result = await main();}
  catch (error) {
    const code = /^HENRY_AUTHOR_[A-Z0-9_]+$/.test(error.message) ? error.message : 'HENRY_AUTHOR_LAUNCH_PATH_INVALID';
    result = {code,launchState:'not_started'};
  }
  console.log(JSON.stringify({schemaVersion:'henry-author-lane-result/v1',...result}));
  if (result.code) process.exitCode = 1;
}
