import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {codeRoot, dataRoot, data} from './config.js';

const script = path.join(codeRoot, 'scripts/growth_compiler.py');

function runPython(args, input = null) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-X', 'utf8', script, ...args], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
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
      reject(Object.assign(new Error(err.trim() || `growth_compiler exited with ${code}`), {status: 400}));
    });
    child.stdin.end(input === null ? '' : JSON.stringify(input));
  });
}

export function compileChannelGrowth(channel, {baseDataRoot = dataRoot, seed = null} = {}) {
  if (!/^[a-z0-9-]+$/.test(channel || '')) {
    return Promise.reject(Object.assign(new Error('Mã kênh không hợp lệ.'), {status: 400}));
  }
  const args = ['compile', channel, '--data-root', baseDataRoot];
  if (seed !== null && seed !== undefined) args.push('--seed', String(seed));
  return runPython(args);
}

export function recordPackagingBandit(payload, {baseDataRoot = dataRoot} = {}) {
  return runPython(['record-bandit', '--data-root', baseDataRoot], payload);
}

export function listGrowthPlans(baseData = data) {
  const dir = path.join(baseData, 'growth');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('-evolution-plan.json'))
    .sort()
    .map(f => {
      try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; }
    })
    .filter(Boolean);
}
