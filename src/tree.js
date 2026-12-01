/**
 * tree.js — 打印课程目录与每节剩余任务点
 * 用法: node src/tree.js [--json]
 */
import { CdpConnection, Page } from './cdp.js';
import { CourseTree } from './course.js';
import { PORT } from './config.js';

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();

const tree = new CourseTree(page);
await tree.open();

const sections = await tree.sections();
const asJson = process.argv.includes('--json');

if (asJson) {
  console.log(JSON.stringify(sections, null, 1));
} else {
  console.log(`共 ${sections.length} 节`);
  for (const s of sections.slice(0, 12)) {
    const mark = s.remaining === 0 ? '✅ 已完成' : `剩余 ${s.remaining} 个任务点`;
    console.log(`  ${s.index.padEnd(5)} ${s.name.slice(0, 24).padEnd(26)} ${mark}`);
  }
}
conn.close();