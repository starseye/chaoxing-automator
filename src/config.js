/**
 * config.js — 已探明的课程常量（音乐鉴赏）
 */
export const PORT = 9333;
export const PROFILE = 'D:/cxwork/profile';

export const COURSE = {
  name: '音乐鉴赏',
  courseid: '266656987',
  clazzid: '153533626',
  cpi: '491603278',
  teacher: '周海宏',
  // 章节树入口（拿到 toOld 需要的 chapterId 后拼 cards URL）
  treeUrl:
    'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse' +
    '?courseid=266656987&clazzid=153533626&cpi=491603278&ut=s&userId=425575748',
};

/** 每节的卡片序列：0 学习目标 / 1 视频 / 2 章节测验 */
export const CARD = { GOAL: 0, VIDEO: 1, WORK: 2 };

export function cardsUrl(knowledgeid, num, course = COURSE) {
  return (
    'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards' +
    `?clazzid=${course.clazzid}&courseid=${course.courseid}&knowledgeid=${knowledgeid}` +
    `&num=${num}&ut=s&cpi=${course.cpi}&v=2025-0424-10`
  );
}

export const WINDOW_BOUNDS = {
  visible: { left: 1300, top: -220, width: 1500, height: 980, windowState: 'normal' }, // 副屏
  hidden: { left: -2400, top: 0, width: 1200, height: 800, windowState: 'normal' },
};