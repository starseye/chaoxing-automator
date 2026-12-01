/**
 * paths.js — 统一路径解析
 * 默认工作目录 D:/cxwork；可用环境变量 CX_HOME 指到别处（方便复制给朋友用）。
 */
import fs from 'node:fs';
import path from 'node:path';

export const CX_HOME = process.env.CX_HOME || 'D:/cxwork';

export const PATHS = {
  home: CX_HOME,
  progress: path.join(CX_HOME, 'progress.json'),
  fontMaps: path.join(CX_HOME, 'font-maps.json'),
  refTable: path.join(CX_HOME, 'cx.bin'),
  status: path.join(CX_HOME, 'status.json'),
  pause: path.join(CX_HOME, 'PAUSE'),
  done: path.join(CX_HOME, 'DONE.txt'),
  blocked: path.join(CX_HOME, 'blocked.json'),
  faceAlert: path.join(CX_HOME, 'FACE-ALERT.txt'),
  profile: path.join(CX_HOME, 'profile'),
};

export function ensureHome() {
  try { fs.mkdirSync(CX_HOME, { recursive: true }); } catch { /* 已存在 */ }
  return CX_HOME;
}