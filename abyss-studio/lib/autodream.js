import path from 'node:path';
import {spawn} from 'node:child_process';
import {codeRoot, dataRoot} from './config.js';

const script = path.join(codeRoot, 'scripts/autodream_memory.py');

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-X', 'utf8', script, ...args], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataRoot},
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { err += c; });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) {
        try { return resolve(JSON.parse(out.trim())); } catch (e) { return reject(e); }
      }
      reject(Object.assign(new Error(err.trim() || `autodream exited with ${code}`), {status: 400}));
    });
  });
}

export const consolidateChannelMemory = (channel, baseDataRoot = dataRoot) =>
  run(['consolidate', channel, '--data-root', baseDataRoot]);

export const recallChannelHistory = (channel, query, baseDataRoot = dataRoot) =>
  run(['recall', channel, query, '--data-root', baseDataRoot]);

export const runRepoGcScan = (baseDataRoot = dataRoot, baseCodeRoot = codeRoot) =>
  run(['gc-scan', '--data-root', baseDataRoot, '--code-root', baseCodeRoot]);
