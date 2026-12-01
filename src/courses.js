/**
 * courses.js — 课程清单枚举
 * 从「我学的课」页面读出所有课程：courseid / clazzid / 名称 / 任务点进度
 */
import { CdpConnection, Page } from './cdp.js';

export class CourseList {
  static PAGE =
    'https://mooc2-ans.chaoxing.com/visit/interaction';

  /** 打开课程列表并解析（会自动处理 s 参数） */
  static async fetch(page) {
    // 先回个人空间拿带 session 的课程页地址
    await page.navigate('https://i.chaoxing.com/base', 7000);
    page.invalidate();
    const s = await page.evaluate(`(() => {
      const f = [...document.querySelectorAll('iframe')].find((x) => (x.src || '').includes('/visit/interaction'));
      return f ? f.src : null;
    })()`);

    if (s) {
      await page.navigate(s, 8000);
      page.invalidate();
    } else {
      await page.navigate(CourseList.PAGE, 8000);
      page.invalidate();
    }

    const raw = await page.evaluate(`(() => {
      const out = [];
      const cards = [...document.querySelectorAll('.course.learnCourse, .course')];
      const seen = new Set();
      for (const card of cards) {
        const link = card.querySelector('a[href*="stucoursemiddle"]');
      const href = link ? link.href : '';
      const cpiM = href.match(/cpi=(\d+)/);
      const cid = card.querySelector('input.courseId');
        const kid = card.querySelector('input.clazzId');
        if (!cid || !kid) continue;
        const key = cid.value + '_' + kid.value;
        if (seen.has(key)) continue;
        seen.add(key);
        const nameEl = card.querySelector('.course-name') || card.querySelector('.inlineBlock');
        const progEl = card.querySelector('.bar-tip');
        const txt = (card.innerText || '').replace(/\\s+/g, ' ');
        const prog = txt.match(/(\\d+)\\/(\\d+)/);
        out.push({
          key,
          courseid: cid.value,
          clazzid: kid.value,
          cpi: cpiM ? cpiM[1] : null,
          name: (nameEl ? nameEl.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 30),
          done: prog ? Number(prog[1]) : null,
          total: prog ? Number(prog[2]) : null,
          ended: /课程已结束/.test(txt),
        });
      }
      return JSON.stringify(out);
    })()`);
    return JSON.parse(raw);
  }
}

// CLI: node src/courses.js
if (process.argv[1] && process.argv[1].endsWith('courses.js')) {
  const conn = await CdpConnection.open(9333);
  const page = await Page.attach(conn, /chaoxing/);
  await page.enable();
  const list = await CourseList.fetch(page);
  console.log(`共 ${list.length} 门课:`);
  for (const c of list) {
    const p = c.total ? `${c.done}/${c.total}（${Math.round((c.done / c.total) * 100)}%）` : '?';
    console.log(`  ${c.name.padEnd(20)} courseid=${c.courseid} clazzid=${c.clazzid}  任务点 ${p}`);
  }
  conn.close();
}
