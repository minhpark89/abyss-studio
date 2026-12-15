import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const VALID_ROLES = new Set(['standalone', 'hub', 'worker', 'hybrid']);

export function normalizeRole(value) {
  const clean = String(value || 'standalone').trim().toLowerCase();
  if (!VALID_ROLES.has(clean)) throw Error(`Invalid ABYSS_ROLE "${value}". Expected standalone, hub, worker, or hybrid.`);
  return clean;
}

export function normalizeNodeId(value) {
  const clean = String(value || os.hostname() || 'node').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || 'node';
}

export const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const root = codeRoot;
export const dataRoot = process.env.ABYSS_DATA_DIR ? path.resolve(process.env.ABYSS_DATA_DIR) : codeRoot;
export const role = normalizeRole(process.env.ABYSS_ROLE);
export const nodeId = normalizeNodeId(process.env.ABYSS_NODE_ID);

export const data = path.join(dataRoot, 'data');
export const production = path.join(dataRoot, 'production');
export const output = path.join(dataRoot, 'output');
export const outputs = path.join(dataRoot, 'outputs');

export const research = process.env.VIRAL_RESEARCH_ROOT || 'E:/DROPSHIP/SHARE LAPTOP/VIRAL RESEARCH';
export const repo = path.join(research, 'repo');

const localHasPlaywright = fs.existsSync(path.join(codeRoot, 'node_modules/playwright/package.json'));
const localHasElectron = fs.existsSync(path.join(codeRoot, 'node_modules/electron/package.json'));
const repoHasPkg = fs.existsSync(path.join(repo, 'package.json'));
const requireBase = (localHasElectron || localHasPlaywright || !repoHasPkg) ? codeRoot : repo;
export const requireResearch = createRequire(path.join(requireBase, 'package.json'));
export const moduleResearch = name => import(pathToFileURL(path.join(repo, 'server', name)).href);

const dataHardwareFile = path.join(production, 'hardware-acceleration.json');
const codeHardwareFile = path.join(codeRoot, 'production/hardware-acceleration.json');
export const hardwareFile = fs.existsSync(dataHardwareFile) ? dataHardwareFile : codeHardwareFile;
const renderSettings = fs.existsSync(hardwareFile) ? JSON.parse(fs.readFileSync(hardwareFile, 'utf8')) : {};

export const ffmpeg = process.env.ABYSS_FFMPEG || (renderSettings.ffmpeg ? path.resolve(codeRoot, renderSettings.ffmpeg) : path.join(repo, 'bin', 'ffmpeg.exe'));
export const ffprobe = process.env.FFPROBE_PATH || (fs.existsSync(path.join(repo, 'bin', 'ffprobe.exe')) ? path.join(repo, 'bin', 'ffprobe.exe') : 'ffprobe');
