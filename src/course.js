/**
 * course.js — 章节树对象
 * 职责：把课程目录读成结构化的节列表，并查询某一节还剩几个任务点（绿标判定）。
 * 判定依据：目录行里的 input.knowledgeJobCount = 该节剩余未完成任务点数，0 即全绿。
 */
import { COURSE, WINDOW_BOUNDS, PORT } from './config.js';

export class CourseTree {
  constructor(page, course = COURSE) {
    this.page = page;
    this.course = course;
    this.treeUrl =
      'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse' +
      `?courseid=${course.courseid}&clazzid=${course.clazzid}&cpi=${course.cpi}` +
      `&ut=s&userId=${course.userId || 425575748}`;
  }

  async open({ keepWindow = true } = {}) {
    // 先走课程壳页，再从壳页里取出带完整 token 的目录地址——
    // 这样不依赖硬编码的 userId，换账号也能直接用
    const shell =
      'https://mooc1.chaoxing.com/visit/stucoursemiddle' +
      `?courseid=${this.course.courseid}&clazzid=${this.course.clazzid}&cpi=${this.course.cpi}&ismooc2=1&v=2`;
    try {
      await this.page.navigate(shell, 8000);
      this.page.invalidate();
      const src = await this.page.evaluate(`(() => {
        const f = [...document.querySelectorAll('iframe')].find((x) => (x.src || '').includes('studentcourse'));
        return f ? f.src : null;
      })()`);
      if (src) {
        await this.page.navigate(src, 8000);
        this.page.invalidate();
        if (keepWindow) await this.page.setBounds(WINDOW_BOUNDS.visible);
        return this;
      }
    } catch { /* 回退到拼 URL */ }

    await this.page.navigate(this.treeUrl, 8000);
    this.page.invalidate();
    if (keepWindow) await this.page.setBounds(WINDOW_BOUNDS.visible);
    return this;
  }

  /** 所有二级节：[{ chapterId, index, name, remaining, locked }]
   *  注意：目录折叠时子节没有 onclick，但 id 仍是 cur<chapterId>，所以用 id 兜底解析 */
  async sections() {
    const raw = await this.page.evaluate(`(() => {
      const out = [];
      document.querySelectorAll('.chapter_item').forEach((el) => {
        const oc = el.getAttribute('onclick') || '';
        const m = oc.match(/toOld\\('(\\d+)',\\s*'(\\d+)',\\s*'(\\d+)'/);
        const idm = /^cur(\\d+)$/.exec(el.id || '');
        const chapterId = m ? m[2] : (idm ? idm[1] : null);
        if (!chapterId) return;                       // 章标题行，跳过
        const nameEl = el.querySelector('.catalog_name');
        const cntEl = el.querySelector('.knowledgeJobCount');
        const sbar = el.querySelector('.catalog_sbar');
        const row = el.closest('li') || el.parentElement;
        out.push({
          courseid: m ? m[1] : null,
          chapterId,
          clazzid: m ? m[3] : null,
          index: sbar ? sbar.innerText.trim() : '',
          name: nameEl ? nameEl.innerText.replace(/\\s+/g, ' ').trim() : (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
          remaining: cntEl ? Number(cntEl.value) : null,
          locked: !m,
        });
      });
      return JSON.stringify(out);
    })()`);
    return JSON.parse(raw);
  }

  /** 某节剩余任务点数（0 = 该节全绿） */
  async remainingPoints(chapterId) {
    const list = await this.sections();
    const hit = list.find((s) => s.chapterId === chapterId);
    return hit ? hit.remaining : null;
  }

  /** 该节是否全部任务点完成 */
  async isSectionDone(chapterId) {
    const remaining = await this.remainingPoints(chapterId);
    return remaining === 0;
  }
}