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

export const research = process.env.VIRAL_RESEARCH_ROOT
  ? path.resolve(process.env.VIRAL_RESEARCH_ROOT)
  : path.join(codeRoot, 'research');
export const repo = process.env.VIRAL_RESEARCH_ROOT
  ? path.join(research, 'repo')
  : codeRoot;

const siblingStudio = path.resolve(codeRoot, '..', 'abyss-studio-github', 'abyss-studio');
const hasPkg = (dir, mod) => fs.existsSync(path.join(dir, 'node_modules', mod, 'package.json'));
const requireBase = (() => {
  if (hasPkg(codeRoot, 'playwright') || hasPkg(codeRoot, 'electron')) return codeRoot;
  if (process.env.VIRAL_RESEARCH_ROOT && fs.existsSync(path.join(repo, 'package.json'))) return repo;
  if (hasPkg(siblingStudio, 'playwright') || hasPkg(siblingStudio, 'electron')) return siblingStudio;
  return codeRoot;
})();
export const requireResearch = createRequire(path.join(requireBase, 'package.json'));
export const moduleResearch = name => {
  const repoMod = path.join(repo, 'server', name);
  const localMod = path.join(codeRoot, 'lib', name);
  const chosen = fs.existsSync(repoMod) ? repoMod : (fs.existsSync(localMod) ? localMod : repoMod);
  return import(pathToFileURL(chosen).href);
};

const dataHardwareFile = path.join(production, 'hardware-acceleration.json');
const codeHardwareFile = path.join(codeRoot, 'production/hardware-acceleration.json');
export const hardwareFile = fs.existsSync(dataHardwareFile) ? dataHardwareFile : codeHardwareFile;
const renderSettings = fs.existsSync(hardwareFile) ? JSON.parse(fs.readFileSync(hardwareFile, 'utf8')) : {};

const exeExt = process.platform === 'win32' ? '.exe' : '';
const bundledFfmpeg = path.join(codeRoot, 'tools', 'ffmpeg-nvenc', `ffmpeg${exeExt}`);
const bundledFfprobe = path.join(codeRoot, 'tools', 'ffmpeg-nvenc', `ffprobe${exeExt}`);
export const ffmpeg = process.env.ABYSS_FFMPEG
  || (renderSettings.ffmpeg ? path.resolve(codeRoot, renderSettings.ffmpeg) : null)
  || (fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : `ffmpeg${exeExt}`);
const siblingFfprobe = path.join(path.dirname(ffmpeg), `ffprobe${exeExt}`);
export const ffprobe = process.env.FFPROBE_PATH
  || (fs.existsSync(bundledFfprobe) ? bundledFfprobe : null)
  || (fs.existsSync(siblingFfprobe) ? siblingFfprobe : `ffprobe${exeExt}`);
