import path from 'node:path';
import {spawn} from 'node:child_process';
import {codeRoot, dataRoot} from './config.js';
import {telemetry} from './telemetry-tracer.js';

const qaScript = path.join(codeRoot, 'scripts/qa_funnel.py');

export function runQaFunnel({
  video = null,
  channel = '',
  deliveryDir = null,
  timestamps = [],
  checkFullBleed = false,
  paidVlmEnabled = false,
  tracer = telemetry,
} = {}) {
  const span = tracer.startSpan('qa.funnel', {attributes: {channel, has_video: Boolean(video), check_full_bleed: checkFullBleed}});
  const args = ['-X', 'utf8', qaScript];
  if (video) args.push('--video', String(video));
  if (channel) args.push('--channel', String(channel));
  if (deliveryDir) args.push('--delivery-dir', String(deliveryDir));
  if (timestamps.length) args.push('--timestamps', timestamps.join(','));
  if (checkFullBleed) args.push('--check-full-bleed');
  if (paidVlmEnabled) args.push('--paid-vlm-enabled');

  return new Promise((resolve, reject) => {
    const child = spawn('python', args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, ABYSS_CODE_DIR: codeRoot, ABYSS_DATA_DIR: dataRoot},
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', error => {
      span.end({status: 'error', error: error.message});
      reject(error);
    });
    child.once('close', code => {
      try {
        const parsed = JSON.parse(out.trim());
        span.end({status: parsed.passed ? 'ok' : 'error', error: parsed.passed ? null : `${parsed.defect_count} QA defects`, extra: {defect_count: parsed.defect_count}});
        resolve(parsed);
      } catch (parseErr) {
        const msg = err.trim() || parseErr.message || `qa_funnel exited with ${code}`;
        span.end({status: 'error', error: msg});
        reject(new Error(msg));
      }
    });
  });
}
