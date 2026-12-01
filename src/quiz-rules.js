/**
 * quiz-rules.js — 章节测验答题规则
 *
 * 思路：不做纯随机。每条规则用「题干关键词 → 选项关键词」的方式命中，
 * 命中就用选项文本定位答案（不依赖 A/B/C 的顺序）；命中不了再走启发式兜底。
 *
 * 规则来源：周海宏《音乐鉴赏》的核心观点（课程视频与学习目标里反复出现的判断）。
 * 这套规则只保证「比瞎蒙强」，不保证全对——小测按要求不追求高分。
 */

/** 规则表：[题干正则, 正确选项里应包含的关键词] */
export const RULES = [
  // —— 音乐的本体属性 ——
  [/音乐不具有|不能直接传达/, '语义'],
  [/音乐是.*听觉.*艺术|听觉的艺术/, '听觉'],
  [/音乐.*情绪的艺术|情绪的艺术/, '情绪'],
  [/音乐.*时间.*艺术/, '时间'],
  [/联觉/, '联觉'],
  [/声音.*属性|音响.*属性/, '听觉'],

  [/青主|音乐专著/, '乐话'],

  // —— 音乐审美与教育 ——
  [/普及.*核心|教育.*核心/, '内化'],
  [/审美.*核心/, '审美'],
  [/文学化.*美术化|解说音乐|用文字解说/, '错'],
  [/听不懂.*原因|不具备.*细胞/, '对'],
  [/音乐细胞/, '对'],
  [/音乐.*理解.*感受|注重.*自己的感受/, '对'],
  [/阐释|过度解释/, '感受'],

  // —— 审美能力 / 经验 ——
  [/审美能力.*知觉|知觉能力/, '知觉'],
  [/审美能力.*专注|专注能力/, '专注'],
  [/记忆.*再认|再认能力/, '记忆'],
  [/反应习惯/, '反应'],
  [/期待/, '期待'],
  [/风格.*文化经验|文化经验/, '文化'],
  [/形式.*体裁经验|体裁经验/, '体裁'],
  [/和声之美|和声/, '和声'],
  [/炫.*技|技术.*炫/, '技'],
  [/内容.*题材/, '题材'],

  // —— 结构与标准 ——
  [/结构层次|结构.*重要/, '中景'],
  [/远景|中景|近景/, '中景'],
  [/连贯.*流畅|流畅/, '连贯'],
  [/变化.*新颖|新颖/, '新颖'],
  [/审美判断标准|判断指标/, '标准'],
  [/丰富性/, '丰富'],

  // —— 演奏 ——
  [/细节控制|细节.*重要/, '细节'],
  [/欣赏水平.*演奏|演奏水平/, '欣赏'],
];

/** 判断题里，「错」类表述的特征词 */
const NEGATIVE_HINTS = [/不是|不能|不需要|无关|没有|不属于|错误/];

/**
 * 用规则给一道题挑选项值。
 * @param {{title:string, options:string[], values:string[], type:number}} q
 * @returns {{value:string|null, by:string}}
 */
export function pickByRules(q) {
  const title = (q.title || '').replace(/\s+/g, '');
  const opts = q.options || [];
  const values = q.values || [];
  const isJudge = q.type === 3;

  for (const [re, kw] of RULES) {
    if (!re.test(title)) continue;

    if (isJudge) {
      // 判断题：只有规则明确写了「对/错」才采信；写了别的关键词说明该规则不适用于判断题
      if (kw !== '对' && kw !== '错') continue;
      const wantTrue = kw === '对';
      const idx = opts.findIndex((o) => (wantTrue ? /^(对|√|正确|是)/.test(o.trim()) : /^(错|×|错误|否)/.test(o.trim())));
      if (idx >= 0 && values[idx]) return { value: values[idx], by: 'rule:' + re.source.slice(0, 12) };
      // 选项是 A/B 形式时按位置
      if (values.length === 2) return { value: wantTrue ? values[0] : values[1], by: 'rule-pos:' + re.source.slice(0, 12) };
      continue;
    }

    const idx = opts.findIndex((o) => o.includes(kw));
    if (idx >= 0 && values[idx]) return { value: values[idx], by: 'rule:' + re.source.slice(0, 12) };
  }

  return { value: null, by: 'no-match' };
}

/** 启发式兜底：判断题偏「对」，单选题取最长选项（中文试卷的经验分布） */
export function pickByHeuristic(q) {
  const opts = q.options || [];
  const values = q.values || [];
  if (!values.length) return { value: null, by: 'empty' };

  if (q.type === 3) {
    const idx = opts.findIndex((o) => /^(对|√|正确|是)/.test(o.trim()));
    if (idx >= 0 && values[idx]) return { value: values[idx], by: 'heur:judge-true' };
    return { value: values[0], by: 'heur:judge-first' };
  }

  let best = 0;
  for (let i = 1; i < opts.length; i++) if ((opts[i] || '').length > (opts[best] || '').length) best = i;
  return { value: values[best], by: 'heur:longest' };
}

/** 综合：规则优先，兜底启发式 */
export function answerQuestion(q) {
  const r = pickByRules(q);
  if (r.value) return r;
  return pickByHeuristic(q);
}
