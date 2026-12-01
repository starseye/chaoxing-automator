/**
 * exam-run.js — 期末考试入口
 *
 * 策略（按用户要求）：
 *   · 默认：进考场 → 解密整卷 → 逐题作答 → 直接提交，不中途问人
 *   · 开考前若有人脸识别：停住等本人识别，通过后自动继续，答完自动提交
 *   · 想只看卷不提交：加 --no-submit
 *
 * 用法：
 *   node src/exam-run.js --paper                    只进考场读卷（不答、不交）
 *   node src/exam-run.js --answers=A,B,true         按答案作答并自动提交
 *   node src/exam-run.js --answers=... --no-submit  只填不交（调试用）
 */
import { CdpConnection, Page } from './cdp.js';
import { ExamRunner } from './exam.js';
import { WorkSheet } from './work.js';
import { PORT, WINDOW_BOUNDS } from './config.js';

const args = process.argv.slice(2);
const paperOnly = args.includes('--paper');
const noSubmit = args.includes('--no-submit');
const answers = ((args.find((a) => a.startsWith('--answers=')) || '').split('=')[1] || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

const conn = await CdpConnection.open(PORT);
const page = await Page.attach(conn, /chaoxing/);
await page.enable();
await page.setBounds(WINDOW_BOUNDS.visible);

const runner = new ExamRunner(page, {
  onNotify: async (state) => {
    process.stdout.write('\u0007\u0007');
    console.log('\n' + '='.repeat(56));
    console.log('  人 脸 识 别 —— 请现在到学习通窗口完成识别');
    console.log('  识别通过后脚本自动继续答题并提交，不用回复我');
    console.log('='.repeat(56) + '\n');
  },
});

if (paperOnly) {
  const enter = await runner.enter();
  if (!enter.hasBtn) { console.log('没有可进入的考试'); conn.close(); process.exit(0); }
  await runner.start();
  const paper = await runner.readPaper();
  console.log(`\n整卷 ${paper.count} 题:`);
  for (const q of paper.questions) {
    console.log(`\n[${q.i}] ${WorkSheet.typeName(q.type)} ${(q.title || '').replace(/^\d+\s*/, '')}`);
    q.options.forEach((o, k) => console.log(`     ${String.fromCharCode(65 + k)}. ${o}`));
  }
  console.log('\n（只读模式，未作答、未提交）');
  conn.close();
  process.exit(0);
}

if (!answers.length) {
  console.log('没有提供 --answers，也未指定 --paper。');
  conn.close();
  process.exit(0);
}

const r = await runner.run(answers, { submit: !noSubmit });
console.log('\n结果:', JSON.stringify(r, null, 1));
conn.close();