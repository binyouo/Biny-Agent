/**
 * 远程主机上的文件助手：经 SSH 标准输入输出运行，按行收发 JSON-RPC，不监听任何端口。
 * 只依赖 Node.js（≥16）或 Bun；文件名带内容哈希，内容变化时自动换新文件。
 * 这段源码作为字符串上传，里面不能出现反引号与模板插值。
 */
export const remoteDaemonVersion = 1;

export const remoteDaemonSource = String.raw`#!/usr/bin/env node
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

function info(st) {
  return { type: st.isDirectory() ? 'directory' : st.isFile() ? 'file' : st.isSymbolicLink() ? 'symlink' : 'other', size: st.size, mtimeMs: st.mtimeMs, mode: st.mode & 0o7777 };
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
  let seen = 0;
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit || ++seen > MAX_WALK_ENTRIES) return;
      if (SKIP.has(entry.name)) continue;
      if (!params.dot && entry.name.startsWith('.')) continue;
      const relative = rel ? rel + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      if (matcher.test(relative)) {
        try { const st = await fs.stat(full); out.push({ path: relative, type: info(st).type, size: st.size, mtimeMs: st.mtimeMs }); } catch {}
      }
      if (entry.isDirectory()) await walk(full, relative);
    }
  };
  await walk(root, '');
  return { items: out, truncated: out.length >= limit || seen > MAX_WALK_ENTRIES };
}

async function writeAtomic(params) {
  const target = expand(params.path);
  const data = Buffer.from(String(params.b64 || ''), 'base64');
  if (params.mkdirp) await fs.mkdir(path.dirname(target), { recursive: true });
  let mode;
  try {
    const st = await fs.stat(target);
    if (params.exclusive) throw Object.assign(new Error('file exists'), { code: 'EEXIST' });
    if (params.expected === null) throw Object.assign(new Error('file was created after it was read'), { code: 'ECHANGED' });
    if (params.expected && (st.size !== params.expected.size || st.mtimeMs !== params.expected.mtimeMs)) throw Object.assign(new Error('file changed after it was read'), { code: 'ECHANGED' });
    mode = st.mode & 0o7777;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (params.expected) throw Object.assign(new Error('file was removed after it was read'), { code: 'ECHANGED' });
  }
  const temporary = path.join(path.dirname(target), '.' + path.basename(target) + '.biny-' + process.pid + '-' + Date.now() + '.tmp');
  await fs.writeFile(temporary, data, mode === undefined ? undefined : { mode });
  try { await fs.rename(temporary, target); } catch (error) { await fs.rm(temporary, { force: true }); throw error; }
  const st = await fs.stat(target);
  return { size: st.size, mtimeMs: st.mtimeMs };
}

const methods = {
  async hello() {
    return { version: VERSION, home: os.homedir(), platform: process.platform, hostname: os.hostname(), runtime: process.versions.bun ? 'bun ' + process.versions.bun : 'node ' + process.version };
  },
  async stat(p) { return info(await fs.stat(expand(p.path))); },
  async lstat(p) { return info(await fs.lstat(expand(p.path))); },
  async exists(p) { try { await fs.access(expand(p.path)); return { exists: true }; } catch { return { exists: false }; } },
  async readFile(p) {
    const file = expand(p.path);
    const st = await fs.stat(file);
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' });
    const max = Math.min(Number(p.maxBytes) || MAX_READ_BYTES, MAX_READ_BYTES);
    if (st.size > max) throw Object.assign(new Error('file is larger than ' + max + ' bytes'), { code: 'EFBIG' });
    const data = await fs.readFile(file);
    return { b64: data.toString('base64'), size: st.size, mtimeMs: st.mtimeMs };
  },
  writeFile: writeAtomic,
  async mkdir(p) { await fs.mkdir(expand(p.path), { recursive: p.recursive !== false }); return {}; },
  async rm(p) { await fs.rm(expand(p.path), { recursive: Boolean(p.recursive), force: Boolean(p.force) }); return {}; },
  async rename(p) { await fs.rename(expand(p.from), expand(p.to)); return {}; },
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
