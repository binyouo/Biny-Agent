/**
 * 远程主机上的文件助手：经 SSH 标准输入输出运行，按行收发 JSON-RPC，不监听任何端口。
 * 只依赖 Node.js（≥16）或 Bun；文件名带内容哈希，内容变化时自动换新文件。
 * 这段源码作为字符串上传，里面不能出现反引号与模板插值。
 */
export const remoteDaemonVersion = 1;

export const remoteDaemonSource = String.raw`#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, renameSync, unlinkSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const VERSION = 1;
const MAX_READ_BYTES = 48 * 1024 * 1024;
const MAX_WALK_ENTRIES = 200000;
const SKIP = new Set(['.git']);

function expand(p) {
  if (typeof p !== 'string' || !p) throw Object.assign(new Error('path is required'), { code: 'EINVAL' });
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

// 调用方给出 root 时，目标（不存在则取最近的已存在上级）的真实路径必须仍在 root 的真实路径之内，
// 防止项目里的符号链接把读写带到工作区外。
async function contained(p, root) {
  const base = await fs.realpath(expand(root));
  let probe = path.resolve(expand(p));
  for (;;) {
    let real;
    try { real = await fs.realpath(probe); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(probe);
      if (parent === probe) return;
      probe = parent;
      continue;
    }
    const rel = path.relative(base, real);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Object.assign(new Error('path resolves outside the workspace: ' + p), { code: 'EOUTSIDE' });
    return;
  }
}
const PATH_KEYS = ['path', 'from', 'to', 'cwd'];

function version(st) {
  return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
}

function info(st) {
  return { version: version(st), type: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : st.isSymbolicLink() ? 'symlink' : 'other', size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o7777 };
}

function globRegExp(pattern) {
  let pat = pattern.replace(/\\/g, '/');
  if (pat.startsWith('./')) pat = pat.slice(2);
  if (!pat.includes('/')) pat = '**/' + pat;
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = pat.indexOf(']', i + 1);
      if (end < 0) re += '\\['; else { re += '[' + pat.slice(i + 1, end).replace(/^!/, '^') + ']'; i = end; }
    } else if (c === '{') {
      const end = pat.indexOf('}', i + 1);
      if (end < 0) re += '\\{'; else { re += '(?:' + pat.slice(i + 1, end).split(',').map(s => s.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('|') + ')'; i = end; }
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

async function glob(params) {
  const root = expand(params.cwd);
  const matcher = globRegExp(String(params.pattern || '**/*'));
  const limit = Math.min(Number(params.limit) || 200, 5000);
  const out = [];
  const unreadableDirectories = [];
  let seen = 0;
  const key = entry => entry.name + (entry.isDirectory() ? '/' : '');
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch {
      unreadableDirectories.push(rel ? rel.slice(0, -1) : '.');
      return;
    }
    // 先按完整路径顺序遍历，再应用游标和页长，保证下一页能越过前一页的扫描范围。
    entries.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
    for (const entry of entries) {
      if (out.length >= limit || ++seen > MAX_WALK_ENTRIES) return;
      if (SKIP.has(entry.name)) continue;
      if (!params.dot && entry.name.startsWith('.')) continue;
      const relative = rel + entry.name;
      if (entry.isDirectory()) {
        const prefix = relative + '/';
        if (!params.cursor || prefix >= params.cursor || params.cursor.startsWith(prefix)) {
          await walk(path.join(dir, entry.name), prefix);
        }
      } else if (entry.isFile() && (!params.cursor || relative > params.cursor) && matcher.test(relative)) {
        out.push({ path: relative });
      }
    }
  };
  await walk(root, params.prefix || '');
  return { items: out, truncated: seen > MAX_WALK_ENTRIES, unreadableDirectories };
}

function changed() {
  return Object.assign(new Error('file changed after it was read'), { code: 'ECHANGED' });
}

// 让同一助手内其他请求无法插入最后一次校验和提交之间。
function checkedFile(file, expected) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st) throw changed();
  if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EINVAL' });
  if (version(st) !== expected) throw changed();
  return st;
}

function uncertain(error) {
  return Object.assign(new Error('Check file state before retrying: ' + error.message), { code: 'EUNCERTAIN' });
}

async function writeAtomic(params) {
  const target = expand(params.path);
  const data = Buffer.from(String(params.b64 || ''), 'base64');
  const previous = params.expected === null ? undefined : checkedFile(target, params.expected);
  if (!previous && params.mkdirp) await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(path.dirname(target), '.biny-' + randomUUID() + '.tmp');
  const handle = await fs.open(temporary, 'wx', previous ? 0o600 : 0o666);
  let committed = false;
  try {
    try {
      await handle.writeFile(data);
      if (previous) await handle.chmod(previous.mode & 0o777);
    } finally {
      await handle.close();
    }
    if (previous) {
      checkedFile(target, params.expected);
      renameSync(temporary, target);
    } else {
      // 创建时由文件系统独占目标名，不能覆盖并发创建的文件或悬空链接。
      linkSync(temporary, target);
    }
    committed = true;
    return {};
  } finally {
    if (!committed || !previous) {
      try { await fs.unlink(temporary); }
      catch (error) { throw committed ? uncertain(error) : error; }
    }
  }
}

function moveFile(p) {
  const from = expand(p.from);
  const to = expand(p.to);
  const before = checkedFile(from, p.expected);
  linkSync(from, to);
  try {
    // 硬链接会更新 ctime。删源文件前再次确认两个路径都指向刚才的普通文件。
    for (const file of [from, to]) {
      const st = lstatSync(file);
      if (st.dev !== before.dev || st.ino !== before.ino || st.size !== before.size || st.mtimeMs !== before.mtimeMs) throw changed();
    }
    unlinkSync(from);
    return {};
  } catch (error) {
    throw uncertain(error);
  }
}

const methods = {
  async hello() {
    return { version: VERSION, home: os.homedir(), platform: process.platform, hostname: os.hostname(), runtime: process.versions.bun ? 'bun ' + process.versions.bun : 'node ' + process.version };
  },
  async stat(p) { return info(await fs.stat(expand(p.path))); },
  async lstat(p) { return info(await fs.lstat(expand(p.path))); },
  async readFile(p) {
    const file = expand(p.path);
    const st = await fs.stat(file);
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' });
    const max = Math.min(Number(p.maxBytes) || MAX_READ_BYTES, MAX_READ_BYTES);
    if (st.size > max) throw Object.assign(new Error('file is larger than ' + max + ' bytes'), { code: 'EFBIG' });
    try {
      const data = await fs.readFile(file);
      if (version(await fs.stat(file)) !== version(st)) throw changed();
      return { b64: data.toString('base64'), version: version(st) };
    } catch (error) {
      // 只有初次查询的 ENOENT 才代表可新建，读取中被删除属于冲突。
      if (error.code === 'ENOENT') throw changed();
      throw error;
    }
  },
  writeFile: writeAtomic,
  async mkdir(p) { await fs.mkdir(expand(p.path), { recursive: p.recursive !== false }); return {}; },
  rm(p) {
    const file = expand(p.path);
    checkedFile(file, p.expected);
    unlinkSync(file);
    return {};
  },
  rename: moveFile,
  async readdir(p) {
    const entries = await fs.readdir(expand(p.path), { withFileTypes: true });
    return entries.map(e => ({ name: e.name, type: e.isDirectory() ? 'directory' : e.isFile() ? 'file' : e.isSymbolicLink() ? 'symlink' : 'other' }));
  },
  glob
};

const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', async line => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  const method = methods[request.method];
  if (!method) { send({ id: request.id, error: { code: 'ENOMETHOD', message: 'unknown method ' + request.method } }); return; }
  try {
    const params = request.params || {};
    if (params.root !== undefined) for (const key of PATH_KEYS) if (params[key] !== undefined) await contained(params[key], params.root);
    send({ id: request.id, result: await method(params) });
  }
  catch (error) { send({ id: request.id, error: { code: error.code || 'EUNKNOWN', message: String(error.message || error) } }); }
});
input.on('close', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
send({ id: null, event: 'ready', version: VERSION });
`;
