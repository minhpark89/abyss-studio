import fs from 'node:fs';
import path from 'node:path';
import {data} from './config.js';

export function autoresearchStatus(baseData = data) {
  const dir = path.join(baseData, 'autoresearch');
  if (!fs.existsSync(dir)) {
    return {mode: 'manual_opt_in', overnight_auto_enabled: false, runs: []};
  }
  const runs = [];
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.tsv')).sort()) {
    const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).filter(Boolean);
    const rows = lines.slice(1).map(ln => {
      const [at, commit, score, baseline, status, hypothesis] = ln.split('\t');
      return {at, commit, score: Number(score), baseline: Number(baseline), status, hypothesis};
    });
    runs.push({
      file: name,
      kept: rows.filter(r => r.status === 'keep').length,
      discarded: rows.filter(r => r.status?.startsWith('discard')).length,
      latest: rows.at(-1) || null,
    });
  }
  return {mode: 'manual_opt_in', overnight_auto_enabled: false, runs};
}
