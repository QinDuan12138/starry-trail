#!/usr/bin/env node
/**
 * 足迹数据加密脚本
 *
 * 把明文 footprints.json（以及可选的 photos/）加密后写进 site/ 目录，
 * 之后把 site/ 整个上传到 Cloudflare Pages / GitHub Pages 即可。
 *
 * 用法：
 *   FP_PASSWORD='你的口令' node encrypt.mjs
 *   node encrypt.mjs --fuzz 300            # 坐标随机偏移 300 米（防精确定位）
 *   node encrypt.mjs --password 你的口令    # 也可以直接传（会留在 shell 历史里，不推荐）
 *
 * 加密参数（网页端解密时必须一致，改了要重新加密）：
 *   PBKDF2-SHA256 迭代 210000 次 -> AES-256-GCM，tag 拼在密文末尾
 */

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, pbkdf2Sync, createCipheriv } from 'node:crypto';
import readline from 'node:readline';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(ROOT, 'site');
const PHOTOS_SRC = path.join(ROOT, 'photos');
const PHOTOS_OUT = path.join(SITE, 'photos');
const ITER = 210000;

/* ---------- 参数 ---------- */
const argv = process.argv.slice(2);
function arg(name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}
const fuzzMeters = Number(arg('fuzz') || 0);
const dataPath = path.resolve(ROOT, arg('in') || 'footprints.json');

function askPassword(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(q, (a) => {
      rl.close();
      resolve(a);
    });
  });
}

/* ---------- 坐标模糊（确定性：同一条数据每次加密偏移量相同） ---------- */
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function fuzz(fp, meters) {
  const rnd = mulberry32(hashStr(`${fp.id}|${fp.date}`));
  const r = meters * Math.sqrt(rnd());
  const a = 2 * Math.PI * rnd();
  const dLat = (r * Math.cos(a)) / 111320;
  const dLng = (r * Math.sin(a)) / (111320 * Math.cos((fp.lat * Math.PI) / 180));
  return {
    ...fp,
    lat: Number((fp.lat + dLat).toFixed(5)),
    lng: Number((fp.lng + dLng).toFixed(5)),
  };
}

/* ---------- 加密 ---------- */
function encrypt(plainBuf, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = pbkdf2Sync(password, salt, ITER, 32, 'sha256');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    kdf: 'PBKDF2',
    hash: 'SHA-256',
    iter: ITER,
    cipher: 'AES-GCM',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ct: Buffer.concat([ct, tag]).toString('base64'),
  };
}

/* ---------- 主流程 ---------- */
const password =
  arg('password') || process.env.FP_PASSWORD || (await askPassword('请输入加密口令（输入时会显示，注意周围环境）：'));

if (!password || password.length < 8) {
  console.error('口令至少 8 位，已退出。');
  process.exit(1);
}

const raw = JSON.parse(readFileSync(dataPath, 'utf8'));
if (!Array.isArray(raw.footprints)) {
  console.error('footprints.json 里没有 footprints 数组。');
  process.exit(1);
}

// 校验
const ids = new Set();
for (const fp of raw.footprints) {
  if (!fp.id || !fp.city || !fp.place) throw new Error(`缺少字段：${JSON.stringify(fp)}`);
  if (typeof fp.lat !== 'number' || typeof fp.lng !== 'number')
    throw new Error(`${fp.id} 的经纬度必须是数字`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fp.date || ''))
    throw new Error(`${fp.id} 的日期格式应为 YYYY-MM-DD`);
  if (ids.has(fp.id)) throw new Error(`id 重复：${fp.id}`);
  ids.add(fp.id);
}

const out = {
  meta: raw.meta || {},
  footprints: fuzzMeters > 0 ? raw.footprints.map((f) => fuzz(f, fuzzMeters)) : raw.footprints,
};

mkdirSync(SITE, { recursive: true });
const dataEnc = encrypt(Buffer.from(JSON.stringify(out), 'utf8'), password);
writeFileSync(path.join(SITE, 'data.enc'), JSON.stringify(dataEnc));

// 照片（可选）
let photoCount = 0;
const photos = existsSync(PHOTOS_SRC) ? readdirSync(PHOTOS_SRC) : [];
if (photos.length) {
  mkdirSync(PHOTOS_OUT, { recursive: true });
  for (const name of photos) {
    if (name.startsWith('.')) continue;
    const buf = readFileSync(path.join(PHOTOS_SRC, name));
    writeFileSync(
      path.join(PHOTOS_OUT, `${name}.enc`),
      JSON.stringify(encrypt(buf, password))
    );
    photoCount++;
  }
}

// 自检：立刻解一遍，确认没写坏
{
  const { createDecipheriv } = await import('node:crypto');
  const key = pbkdf2Sync(password, Buffer.from(dataEnc.salt, 'base64'), dataEnc.iter, 32, 'sha256');
  const all = Buffer.from(dataEnc.ct, 'base64');
  const body = all.subarray(0, all.length - 16);
  const tag = all.subarray(all.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(dataEnc.iv, 'base64'));
  d.setAuthTag(tag);
  const plain = Buffer.concat([d.update(body), d.final()]);
  JSON.parse(plain.toString('utf8'));
}

const cities = new Set(out.footprints.map((f) => f.city));
const kb = (Buffer.byteLength(JSON.stringify(dataEnc)) / 1024).toFixed(1);
console.log('加密完成');
console.log(`  足迹：${out.footprints.length} 条 / ${cities.size} 座城市`);
console.log(`  照片：${photoCount} 张`);
console.log(`  坐标模糊：${fuzzMeters > 0 ? fuzzMeters + ' 米' : '未启用'}`);
console.log(`  输出：site/data.enc（${kb} KB）`);
if (out.meta && out.meta.sample) {
  console.log('  提醒：当前仍是示例数据（meta.sample = true），记得替换。');
}
