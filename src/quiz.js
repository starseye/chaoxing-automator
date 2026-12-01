/**
 * quiz.js — 答题主流程：解密 → 读题 → 填答案 →（可选）提交
 * 用法:
 *   node src/quiz.js                                  # 只解密 + 打印题目
 *   node src/quiz.js --answers=B,D,true,true          # 按顺序填
 *   node src/quiz.js --answers=B,D,true,true --submit  # 填完提交
 */
import { CdpConnection, Page } from './cdp.js';
import { FontDecoder } from './font.js';
import { WorkSheet } from './work.js';
import { PORT } from './config.js';

const args = process.argv.slice(2);
const answers = ((args.find((a) => a.startsWith('--answers=')) || '').split('=')[1] || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const doSubmit = args.includes('--submit');

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();

// 1) 先解密，否则题干是乱码（ocsjs 源码里专门强调过这一步）
const dec = new FontDecoder(page);
const dr = await dec.decryptPage();
console.log('字体解密:', JSON.stringify(dr));

if (!dr.ok) { conn.close(); process.exit(1); }

// 2) 读题
const sheet = new WorkSheet(page);
await sheet.locate();
const qs = await sheet.questions();
console.log(`\n共 ${qs.length} 题`);
for (const q of qs) {
  console.log(`\n[${q.i}] ${WorkSheet.typeName(q.type)}  ${(q.title || '').replace(/^\d+\s*/, '')}`);
  q.options.forEach((o, k) => console.log(`     ${String.fromCharCode(65 + k)}. ${o}`));
}

// 3) 填答案
if (answers.length) {
  const face = await sheet.faceRecognition();
  if (face.need) {
    console.log('\n⚠ 检测到人脸识别，停止自动答题，请本人处理');
    conn.close();
    process.exit(0);
  }
  console.log('');
  for (let i = 0; i < answers.length; i++) {
    const r = await sheet.choose(i + 1, answers[i]);
    console.log(`  第 ${i + 1} 题 → ${answers[i]}  ${r.ok ? '✔' : '✘ ' + (r.reason || '未生效')}`);
  }
  console.log('回读:', JSON.stringify(await sheet.chosen()));

  if (doSubmit) {
    const r = await sheet.submit();
    console.log('提交:', JSON.stringify(r, null, 1));
  }
}
conn.close();