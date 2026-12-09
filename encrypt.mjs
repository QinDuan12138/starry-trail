#!/usr/bin/env node
/**
 * 足迹数据加密脚本
 *
 * 把明文 footprints.json（以及可选的 photos/）加密后写进 site/ 目录，
 * 之后把 site/ 整个上传到 Cloudflare Pages / GitHub Pages 即可。
 *
 * 用法：
 *   node encrypt.mjs                       # 推荐：交互输入口令两遍，不留 shell 历史
 *   node encrypt.mjs --fuzz 300            # 坐标随机偏移 300 米（防精确定位）
 *   FP_PASSWORD='你的口令' node encrypt.mjs # 写进环境变量（会留在 shell 历史里）
 *   node encrypt.mjs --password 你的口令    # 也可以直接传（同样会留在历史里，不推荐）
 *
 * 口令要求：至少 8 位。忘了口令 = 数据永远解不开，明文 footprints.json 一定要留一份。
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
    const tty = process.stdin.isTTY;
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: tty,
    });
    if (tty) {
      // 关闭回显，只显示星号，避免口令留在屏幕上
      const write = rl._writeToOutput.bind(rl);
      rl._writeToOutput = function (s) {
        if (s.includes(q)) write(s);
        else write('*');
      };
    }
    rl.question(q, (a) => {
      rl.close();
      process.stdout.write('\n');
      resolve(a);
    });
  });
}

const WEAK = /^(12345678|password|qwertyui|abcd1234|11111111|00000000|iloveyou|admin123)$/i;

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
const fromArg = arg('password') || process.env.FP_PASSWORD;
let password;
if (fromArg) {
  password = fromArg;
} else {
  // 交互输入两遍，防止打错（口令错了数据就永远解不开）
  password = await askPassword('请输入加密口令（至少 8 位，输入时只显示星号）：');
  if (password.length >= 8) {
    const again = await askPassword('再输一遍确认：');
    if (again !== password) {
      console.error('两次输入不一致，已退出，未改动任何文件。');
      process.exit(1);
    }
  }
}

if (!password || password.length < 8) {
  console.error(
    `口令至少 8 位（当前 ${password ? password.length : 0} 位），已退出，未改动任何文件。\n` +
      '建议用一句你们俩才知道的话，比如「2026年10月31日松山湖」。'
  );
  process.exit(1);
}
if (WEAK.test(password)) {
  console.error('这个口令太常见了，换一个，已退出。');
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
