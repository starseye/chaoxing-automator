/**
 * font.js — 超星 font-cxsecret 字体反爬解密
 *
 * 原理（移植自 ocsjs 的位图特征匹配）：
 *   密文字 -> 用加密字体在 480×480 画布渲染 -> 取 alpha 通道做盒式平均降采样
 *   -> 按阈值二值化成 16×16 / 24×24 特征 -> 在 7027 字的参考特征表里两级最近邻
 *   -> 得到"这个字形画的其实是哪个字"
 *
 * 与截图读题相比：单题成本从约 1800 token 降到约 350，且不会看错字。
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { RefTable } from './reftable.js';
import { PATHS } from './paths.js';

const MAP_CACHE = PATHS.fontMaps;

/** 页面内执行体：解包特征表 + 渲染 + 两级最近邻 + 改写 DOM */
const PAGE_CRACK = `
(async (fontSrc, chars, tableB64, familyName) => {
  const RENDER = 360, SQ = 480, BASELINE = 384, SHORTLIST = 40, INK = 40;

  const bin = Uint8Array.from(atob(tableB64), (c) => c.charCodeAt(0));
  const dv = new DataView(bin.buffer);
  const count = dv.getUint32(4, true), threshold = dv.getUint32(8, true);
  const gc = dv.getUint32(12, true), gf = dv.getUint32(16, true);
  let off = 20;
  const cps = new Uint32Array(count);
  for (let i = 0; i < count; i++, off += 4) cps[i] = dv.getUint32(off, true);
  const unpack = (offset, dims) => {
    const bytesPer = dims / 8;
    const out = new Uint8Array(count * dims);
    for (let i = 0; i < count; i++) {
      const p = offset + i * bytesPer, o = i * dims;
      for (let b = 0; b < bytesPer; b++) {
        const byte = bin[p + b];
        for (let k = 0; k < 8; k++) out[o + b * 8 + k] = (byte >> (7 - k)) & 1;
      }
    }
    return out;
  };
  const coarseTab = unpack(off, gc * gc); off += (count * gc * gc) / 8;
  const fineTab = unpack(off, gf * gf);

  const face = new FontFace(familyName, 'url("' + fontSrc + '")');
  await Promise.race([
    face.load(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('字体加载超时')), 15000)),
  ]);
  document.fonts.add(face);

  const cv = document.createElement('canvas');
  cv.width = SQ; cv.height = SQ;
  const ctx = cv.getContext('2d', { willReadFrequently: true });

  const renderGlyph = (ch) => {
    ctx.clearRect(0, 0, SQ, SQ);
    ctx.fillStyle = '#fff';
    ctx.font = RENDER + 'px "' + familyName + '"';
    ctx.textBaseline = 'alphabetic';
    const advance = ctx.measureText(ch).width;
    ctx.fillText(ch, (SQ - advance) / 2, BASELINE);
    const px = ctx.getImageData(0, 0, SQ, SQ).data;
    let ink = false;
    for (let i = 3; i < px.length; i += 4) { if (px[i] > INK) { ink = true; break; } }
    if (!ink) return null;
    const W = SQ + 1;
    const ii = new Uint32Array(W * W);
    for (let y = 0; y < SQ; y++) {
      let rowSum = 0;
      const srcRow = y * SQ * 4, dstRow = (y + 1) * W, upRow = y * W;
      for (let x = 0; x < SQ; x++) {
        rowSum += px[srcRow + x * 4 + 3];
        ii[dstRow + x + 1] = ii[upRow + x + 1] + rowSum;
      }
    }
    const box = (n) => {
      const b = SQ / n, area = b * b, out = new Uint8Array(n * n);
      for (let gy = 0; gy < n; gy++) {
        for (let gx = 0; gx < n; gx++) {
          const y0 = gy * b, x0 = gx * b;
          const sum = ii[(y0 + b) * W + x0 + b] - ii[y0 * W + x0 + b] - ii[(y0 + b) * W + x0] + ii[y0 * W + x0];
          out[gy * n + gx] = sum / area > threshold ? 1 : 0;
        }
      }
      return out;
    };
    return { coarse: box(gc), fine: box(gf) };
  };

  // 字体覆盖检测：加密字体只含少量字形，明文区字符会回退到系统字体
  const covCv = document.createElement('canvas');
  covCv.width = 200; covCv.height = 200;
  const covCtx = covCv.getContext('2d', { willReadFrequently: true });
  const isCovered = (ch) => {
    const render = (fb) => {
      covCtx.clearRect(0, 0, 200, 200);
      covCtx.fillStyle = '#fff';
      covCtx.font = '120px "' + familyName + '", ' + fb;
      covCtx.textBaseline = 'middle';
      covCtx.fillText(ch, 10, 100);
      return covCtx.getImageData(0, 0, 200, 200).data;
    };
    const a = render('serif'), b = render('sans-serif');
    let diff = 0;
    for (let i = 3; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]);
    return diff < 1000;
  };

  const bitDist = (tab, idx, dims, q) => {
    let s = 0; const base = idx * dims;
    for (let i = 0; i < dims; i++) if (tab[base + i] !== q[i]) s++;
    return s;
  };

  const crackChar = (feat) => {
    const dists = new Float64Array(count);
    for (let i = 0; i < count; i++) dists[i] = bitDist(coarseTab, i, gc * gc, feat.coarse);
    const sorted = Float64Array.from(dists); sorted.sort();
    const thr = sorted[Math.min(SHORTLIST, count) - 1];
    const cand = [];
    for (let i = 0; i < count; i++) if (dists[i] <= thr) cand.push(i);
    let bestI = -1, best = Infinity, second = Infinity;
    for (const i of cand) {
      const d = bitDist(fineTab, i, gf * gf, feat.fine);
      if (d < best) { second = best; best = d; bestI = i; }
      else if (d < second) second = d;
    }
    return { ch: String.fromCodePoint(cps[bestI]), best, second, margin: second > 0 ? 1 - best / second : 1 };
  };

  const uniq = [...new Set(chars)].filter((c) => c.trim() !== '');
  const map = {}, details = [];
  for (const ch of uniq) {
    if (!isCovered(ch)) { map[ch] = ch; continue; }
    const feat = renderGlyph(ch);
    if (!feat) { map[ch] = ch; continue; }
    const r = crackChar(feat);
    map[ch] = r.ch;
    details.push({ from: ch, to: r.ch, margin: +r.margin.toFixed(3) });
  }
  return JSON.stringify({ map, details });
})
`;

export class FontDecoder {
  constructor(page, { refTable } = {}) {
    this.page = page;
    this.refTable = refTable;
    this.cache = this.#loadCache();
  }

  #loadCache() {
    try { return JSON.parse(fs.readFileSync(MAP_CACHE, 'utf8')); } catch { return {}; }
  }

  #saveCache() {
    fs.writeFileSync(MAP_CACHE, JSON.stringify(this.cache, null, 1));
  }

  /** 页面文档逐层下钻到答题帧 */
  static DESCEND = `
    let doc = document, g = 0;
    while (!doc.querySelector('.TiMu') && g++ < 5) {
      const f = [...doc.querySelectorAll('iframe')].find((x) => (x.src || '').includes('ananas/modules/work')) || doc.querySelector('iframe');
      if (!f) break;
      doc = f.contentDocument || doc;
    }`;

  /** 读出加密字体（data URI）与待破解字符集 */
  async probe() {
    const raw = await this.page.evaluate(`(() => {${FontDecoder.DESCEND}
      const style = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\\n');
      const m = style.match(/url\\(["']?(data:application\\/font-[^"')]+)["']?\\)/);
      const els = [...doc.querySelectorAll('.font-cxsecret')];
      const chars = els.map((e) => e.textContent || '').join('');
      return JSON.stringify({
        ok: !!m,
        fontSrc: m ? m[1] : null,
        chars,
        elCount: els.length,
        sample: chars.slice(0, 40),
      });
    })()`);
    return JSON.parse(raw);
  }

  /** 破解：命中缓存则跳过渲染匹配 */
  async crack(fontSrc, chars) {
    const hash = crypto.createHash('sha1').update(fontSrc).digest('hex').slice(0, 16);
    const uniq = [...new Set([...chars])].filter((c) => c.trim() !== '');
    const cached = this.cache[hash] || {};

    const missing = uniq.filter((c) => !(c in cached));
    if (missing.length === 0) {
      return { map: cached, hash, fromCache: true, missing: 0 };
    }

    if (!this.refTable) this.refTable = await RefTable.load();
    const expr = `${PAGE_CRACK}(${JSON.stringify(fontSrc)}, ${JSON.stringify(missing)}, ${JSON.stringify(this.refTable.toBase64())}, ${JSON.stringify('cxdec-' + hash)})`;
    const res = await this.page.evaluateAsync(expr);
    const parsed = typeof res === 'string' ? JSON.parse(res) : res;

    this.cache[hash] = { ...cached, ...parsed.map };
    this.#saveCache();
    return { map: this.cache[hash], hash, fromCache: false, missing: missing.length, details: parsed.details };
  }

  /** 把映射应用到 DOM 文本节点（只改 text，不动结构） */
  async apply(map) {
    const raw = await this.page.evaluate(`(() => {${FontDecoder.DESCEND}
      const map = ${JSON.stringify(map)};
      const els = [...doc.querySelectorAll('.font-cxsecret')];
      let changed = 0;
      for (const root of els) {
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const n of nodes) {
          const before = n.nodeValue || '';
          const after = [...before].map((c) => map[c] ?? c).join('');
          if (after !== before) { n.nodeValue = after; changed++; }
        }
      }
      const first = els[0] ? els[0].textContent.slice(0, 80) : null;
      return JSON.stringify({ changed, first });
    })()`);
    return JSON.parse(raw);
  }

  /** 一步到位：探测 → 破解 → 改写 */
  async decryptPage() {
    const p = await this.probe();
    if (!p.ok) return { ok: false, reason: '页面没有找到加密字体', ...p };
    const c = await this.crack(p.fontSrc, p.chars);
    const a = await this.apply(c.map);
    return { ok: true, elCount: p.elCount, cracked: Object.keys(c.map).length, fromCache: c.fromCache, changed: a.changed, first: a.first };
  }
}
