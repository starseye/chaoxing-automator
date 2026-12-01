/**
 * store.js — 断点存储（原子写，进程被杀也不丢）
 * 记录每节的三件事：视频看到哪、视频是否完成、作业是否完成。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './paths.js';

export class ProgressStore {
  constructor(file = PATHS.progress) {
    this.file = file;
    this.data = this.#load();
  }

  #load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return { sections: {}, updatedAt: null };
    }
  }

  #flush() {
    this.data.updatedAt = new Date().toISOString();
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);          // 原子替换，避免半截文件
    return this;
  }

  get(sectionId) {
    return this.data.sections[sectionId] || {
      videoMax: 0, videoDur: 0, videoDone: false, workDone: false, workScore: null, examDone: false,
    };
  }

  update(sectionId, patch) {
    const cur = this.get(sectionId);
    this.data.sections[sectionId] = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    this.#flush();
    return this.data.sections[sectionId];
  }

  /** 记录已看位置，只增不减 */
  markWatched(sectionId, cur, dur) {
    const s = this.get(sectionId);
    if (cur > s.videoMax) return this.update(sectionId, { videoMax: +cur.toFixed(1), videoDur: dur || s.videoDur });
    return s;
  }

  pendingSections(allSectionIds) {
    return allSectionIds.filter((id) => {
      const s = this.get(id);
      return !(s.videoDone && s.workDone);
    });
  }

  dump() { return this.data; }
}

export const store = new ProgressStore();
