import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export function atomicWriteFile(target, content, {encoding = 'utf8'} = {}) {
  fs.mkdirSync(path.dirname(target), {recursive: true});
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, {encoding, flag: 'wx'});
    let lastError;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmp, target);
        return target;
      } catch (error) {
        lastError = error;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || attempt === 4) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1));
      }
    }
    throw lastError;
  } finally {
    fs.rmSync(tmp, {force: true});
  }
}

export function atomicWriteJSON(target, value, {indent = 2, trailingNewline = true} = {}) {
  const body = JSON.stringify(value, null, indent) + (trailingNewline ? '\n' : '');
  return atomicWriteFile(target, body, {encoding: 'utf8'});
}
