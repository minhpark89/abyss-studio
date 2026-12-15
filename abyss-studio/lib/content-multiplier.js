import path from 'node:path';
import {spawn} from 'node:child_process';
import {codeRoot, dataRoot} from './config.js';

function runPy(scriptRel, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('python', ['-X', 'utf8', path.join(codeRoot, scriptRel), ...args], {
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
      try {
        const parsed = JSON.parse(out.trim());
        resolve(parsed);
      } catch (parseErr) {
        reject(Object.assign(new Error(err.trim() || parseErr.message || `${scriptRel} exited with ${code}`), {status: 400}));
      }
    });
  });
}

export function planLocalization({channel, episode, master, markets = ['es-ES', 'pt-BR', 'de-DE', 'ja-JP'], paidDubbingEnabled = false, baseDataRoot = dataRoot}) {
  const args = ['localize-plan', channel, episode, String(master), '--markets', markets.join(','), '--data-root', baseDataRoot];
  if (paidDubbingEnabled) args.push('--paid-dubbing-enabled');
  return runPy('scripts/content_multiplier.py', args);
}

export function runRobloxHeadlessCI(directorDir = path.resolve(codeRoot, '../roblox_director')) {
  return runPy('scripts/roblox_headless_ci.py', ['--dir', String(directorDir)]);
}
