/* Tool-output spooler: caps >2k-token / >8KB CLI stdout to disk (data/spool/<ch>/<ep>/<turn>.log)
 * and returns a compact head + error-regex + tail digest so Codex context stays razor-lean. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {data} from './config.js';

const ERROR_LINE_RE = /\b(error|failed|exception|traceback|fatal|not ok|errno|enoent|ebusy|blocked|exit code [1-9])\b/i;

export function createOutputSpooler({
  rootDir = path.join(data, 'spool'),
  maxChars = 8000,
  headLines = 25,
  tailLines = 25,
  maxErrorLines = 15,
} = {}) {
  function spool(rawOutput, {channel = 'studio', episode = 'general', turn = ''} = {}) {
    const text = String(rawOutput ?? '');
    const lines = text.split(/\r?\n/);
    if (text.length <= maxChars && lines.length <= headLines + tailLines + 10) {
      return {
        spooled: false,
        digest: text,
        total_chars: text.length,
        total_lines: lines.length,
        error_lines: 0,
        log_path: null,
      };
    }

    const safeCh = String(channel || 'studio').replace(/[^a-z0-9_-]/gi, '_');
    const safeEp = String(episode || 'general').replace(/[^a-z0-9_-]/gi, '_');
    const safeTurn = String(turn || `${Date.now()}-${randomUUID().slice(0, 8)}`).replace(/[^a-z0-9_.-]/gi, '_');
    const targetDir = path.join(rootDir, safeCh, safeEp);
    fs.mkdirSync(targetDir, {recursive: true});
    const logPath = path.join(targetDir, `${safeTurn}.log`);
    fs.writeFileSync(logPath, text, 'utf8');

    const head = lines.slice(0, headLines);
    const tail = lines.slice(-tailLines);
    const middleStart = headLines;
    const middleEnd = Math.max(middleStart, lines.length - tailLines);
    const errHits = [];
    for (let i = middleStart; i < middleEnd && errHits.length < maxErrorLines; i++) {
      if (ERROR_LINE_RE.test(lines[i])) {
        errHits.push(`L${i + 1}: ${lines[i].slice(0, 220)}`);
      }
    }

    const parts = [
      `[OUTPUT SPOOLED · ${lines.length} lines / ${text.length} chars -> ${logPath}]`,
      `--- HEAD (L1..L${head.length}) ---`,
      ...head,
    ];
    if (errHits.length) {
      parts.push(`--- MATCHED ERRORS (${errHits.length}) ---`, ...errHits);
    }
    parts.push(
      `--- TAIL (L${Math.max(1, lines.length - tail.length + 1)}..L${lines.length}) ---`,
      ...tail,
    );

    return {
      spooled: true,
      digest: parts.join('\n'),
      total_chars: text.length,
      total_lines: lines.length,
      error_lines: errHits.length,
      log_path: logPath,
    };
  }

  return {spool, rootDir};
}

export const outputSpooler = createOutputSpooler();
