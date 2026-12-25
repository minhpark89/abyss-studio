/* 1-Click Manual Assist Publisher for Abyss Omni-Post Hub (v1.6.0).
 * Opens the exact platform upload Studio URL in the destination's Chrome profile,
 * optionally reveals the prepared MP4 in Windows Explorer, and returns ready-to-copy caption text. */
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {codeRoot} from '../config.js';
import {openChrome} from '../channel-chrome.js';
import {chromeTargetForPlatform, platformUploadUrl} from '../publishing/destinations.js';

const execFileAsync = promisify(execFile);

function resolvePythonBin() {
  const candidates = [
    process.env.ABYSS_PYTHON,
    path.resolve(codeRoot, '../runtime/python/python.exe'),
    path.resolve(codeRoot, 'runtime/python/python.exe'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'python';
}

export async function revealLocalFileInExplorer(absPath) {
  if (!absPath || !fs.existsSync(absPath)) return {revealed: false, error: 'Không tìm thấy tệp trên ổ đĩa.'};
  if (process.platform !== 'win32') return {revealed: false, error: 'Chỉ hỗ trợ mở Windows Explorer trên Windows.'};
  const select = 'import sys; from win32com.shell import shell; item=shell.SHILCreateFromPath(sys.argv[1],0)[0]; shell.SHOpenFolderAndSelectItems(item[:-1],[item[-1:]],0)';
  try {
    await execFileAsync(resolvePythonBin(), ['-X', 'utf8', '-c', select, absPath], {windowsHide: true, timeout: 12000});
    return {revealed: true};
  } catch {
    return {revealed: false, error: 'Chưa mở được cửa sổ Explorer — bạn có thể chép đường dẫn tệp trực tiếp.'};
  }
}

export async function openManualPublishAssist({
  channel,
  destination,
  channelYt = null,
  mediaAbsPath = '',
  copyText = '',
  revealExplorer = false,
  port = Number(process.env.NATIVE_STUDIO_PORT || 4320),
} = {}, deps = {}) {
  const target = chromeTargetForPlatform(destination.platform, destination);
  const externalUrl = platformUploadUrl(destination.platform, destination, channelYt);
  const openFn = deps.openChrome || openChrome;

  let browserOpened = false;
  let browserNote = '';
  const openPayload = destination.chromeProfileId
    ? {profileId: destination.chromeProfileId, channel, target}
    : {channel, target};

  try {
    const opened = await openFn(openPayload, port);
    browserOpened = Boolean(opened?.opened !== false);
  } catch (err) {
    browserNote = err?.message || 'Chưa tự mở được Chrome — hãy bấm liên kết Studio trực tiếp.';
  }

  let explorerRevealed = false;
  if (revealExplorer && mediaAbsPath) {
    const revealFn = deps.revealFile || revealLocalFileInExplorer;
    const rev = await revealFn(mediaAbsPath).catch(() => ({revealed: false}));
    explorerRevealed = Boolean(rev?.revealed);
  }

  return {
    ok: true,
    mode: 'manual',
    status: 'manual_opened',
    visibility: destination.platform === 'youtube' ? 'private' : 'draft',
    browserOpened,
    explorerRevealed,
    target,
    externalUrl,
    copyText,
    filePath: mediaAbsPath || '',
    message: browserOpened
      ? `Đã mở trang đăng ${destination.label || destination.platform} trong Chrome. Chép caption và tải tệp MP4 để hoàn tất.`
      : `Đã chuẩn bị gói Đăng tay (${browserNote}). Mở liên kết Studio và dán caption đã tối ưu.`,
  };
}
