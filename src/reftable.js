/**
 * reftable.js — 参考特征表（FRB2）加载与解析
 * 格式（小端）: magic "FRB2" | count u32 | threshold u32 | gc u32 | gf u32
 *              | cps u32×count | coarse 位打包 count×gc²/8 | fine 位打包 count×gf²/8
 */
import fs from 'node:fs';
import { PATHS } from './paths.js';

export class RefTable {
  static DEFAULT_URL = 'https://cdn.ocsjs.com/resources/font/font_ref_cx.bin';
  static DEFAULT_CACHE = PATHS.refTable;

  static async load({ url = RefTable.DEFAULT_URL, cacheFile = RefTable.DEFAULT_CACHE } = {}) {
    let buf;
    if (fs.existsSync(cacheFile)) {
      buf = fs.readFileSync(cacheFile);
    } else {
      const res = await fetch(url);
      if (!res.ok) throw new Error('特征表下载失败 HTTP ' + res.status);
      buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(cacheFile, buf);
    }
    return new RefTable(buf);
  }

  constructor(buf) {
    this.raw = buf;
    const magic = buf.toString('ascii', 0, 4);
    if (magic !== 'FRB2') throw new Error('不是 FRB2 特征表: ' + magic);
    this.count = buf.readUInt32LE(4);
    this.threshold = buf.readUInt32LE(8);
    this.gc = buf.readUInt32LE(12);
    this.gf = buf.readUInt32LE(16);
  }

  /** 供页面内破解脚本使用：把原始二进制 base64 传过去，由页面自己解包 */
  toBase64() {
    return this.raw.toString('base64');
  }

  info() {
    return { count: this.count, threshold: this.threshold, gc: this.gc, gf: this.gf, bytes: this.raw.length };
  }
}
