/* Content-Hash Anchored Line Editor (Hashline pattern):
 * Eliminates stale line-number drift on large scripts by pairing every line with a 4-char content hash.
 * Usage:
 *   node abyss-studio/scripts/hashline-edit.mjs annotate <file> [startLine] [endLine]
 *   node abyss-studio/scripts/hashline-edit.mjs apply <file> <ops.json>
 * ops.json format: [{"anchor":"42:a1b2","replace":"new line text"}] */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function lineHash(line) {
  return createHash('sha256').update(String(line)).digest('hex').slice(0, 4);
}

export function annotateLines(text, startLine = 1, endLine = Infinity) {
  const lines = String(text).split(/\r?\n/);
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.min(lines.length, Number(endLine) || lines.length);
  const out = [];
  for (let i = s; i <= e; i++) {
    out.push(`${i}:${lineHash(lines[i - 1])}|${lines[i - 1]}`);
  }
  return out.join('\n');
}

export function applyHashEdits(text, ops) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/);
  const verified = [];
  for (const op of ops) {
    const m = /^(\d+):([a-f0-9]{4})$/i.exec(String(op.anchor || '').trim());
    if (!m) throw new Error(`Invalid anchor format: ${op.anchor}`);
    const idx = Number(m[1]) - 1;
    const expected = m[2].toLowerCase();
    if (idx < 0 || idx >= lines.length) throw new Error(`Line out of bounds: ${m[1]}`);
    const actual = lineHash(lines[idx]);
    if (actual !== expected) {
      throw new Error(`Hash mismatch at line ${m[1]}: expected ${expected}, actual ${actual} ("${lines[idx].slice(0, 60)}")`);
    }
    verified.push({idx, replace: op.replace});
  }
  // Apply from bottom to top so multi-line insertions never shift earlier indices
  verified.sort((a, b) => b.idx - a.idx);
  for (const v of verified) {
    if (v.replace === null || v.replace === undefined) {
      lines.splice(v.idx, 1);
    } else {
      const replacementLines = String(v.replace).split(/\r?\n/);
      lines.splice(v.idx, 1, ...replacementLines);
    }
  }
  return lines.join(eol);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  const [cmd, file, arg3, arg4] = process.argv.slice(2);
  if (cmd === 'annotate' && file) {
    const raw = fs.readFileSync(file, 'utf8');
    process.stdout.write(annotateLines(raw, arg3, arg4) + '\n');
  } else if (cmd === 'apply' && file && arg3) {
    const raw = fs.readFileSync(file, 'utf8');
    const ops = JSON.parse(fs.readFileSync(arg3, 'utf8'));
    const next = applyHashEdits(raw, ops);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, next, 'utf8');
    fs.renameSync(tmp, file);
    process.stdout.write(JSON.stringify({ok: true, file, applied: ops.length}) + '\n');
  } else {
    process.stderr.write('Usage: hashline-edit.mjs annotate <file> [start] [end] | apply <file> <ops.json>\n');
    process.exit(1);
  }
}
