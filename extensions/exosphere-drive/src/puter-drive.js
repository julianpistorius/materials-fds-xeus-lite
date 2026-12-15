// A JupyterLab Contents.IDrive over puter.fs, rooted at one folder of the signed-in student's files (~/Data8).
// It needs only an object with puter.fs's methods (readdir, stat, read, write, mkdir, delete, move, copy), so the
// unit tests give it a fake. Paths the drive receives are relative to the root ("lab/lab01/lab01.ipynb").
//
// - Listings are cached for `listTtlMs` and dropped on this drive's own changes and on `invalidate` (puter.events,
//   wired up in index.js). A file's own get() always asks the server (a stat, kept `statTtlMs`), so JupyterLab's
//   "the file changed on disk" check before a save sees another tab's save.
// - One checkpoint per file, kept as a copy under <root>/.checkpoints/.
// - Errors never carry the request: puter.js's rejections can hold a session token, so only code and message
//   are passed on.
import { Signal } from '@lumino/signaling';

export const EMPTY_NOTEBOOK = {
  metadata: { orig_nbformat: 4 },
  nbformat_minor: 5,
  nbformat: 4,
  cells: [],
};

/** Hidden in the root's listing: the checkpoints and the record of course files copied in (seed.js). */
export const CHECKPOINTS = '.checkpoints';
export const COURSE_RECORD = '.course-files.json';
const HIDDEN_AT_ROOT = new Set([CHECKPOINTS, COURSE_RECORD]);

const TEXT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.py', '.csv', '.tsv', '.json', '.geojson', '.yml', '.yaml', '.toml', '.ini', '.cfg',
  '.html', '.htm', '.css', '.js', '.mjs', '.ts', '.svg', '.xml', '.r', '.sh', '.tex', '.rst', '.sql', '.log',
]);
const MIMES = {
  '.ipynb': 'application/x-ipynb+json', '.json': 'application/json', '.geojson': 'application/geo+json',
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.py': 'text/x-python', '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values', '.txt': 'text/plain', '.html': 'text/html', '.htm': 'text/html',
  '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.xml': 'application/xml',
  '.yml': 'text/x-yaml', '.yaml': 'text/x-yaml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.pdf': 'application/pdf', '.zip': 'application/zip',
};

export const extOf = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i).toLowerCase() : '';
};
export const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
export const dirOf = (p) => {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
};
export const join = (...parts) => parts.filter((p) => p !== '' && p != null).join('/');

/** A drive-relative path: no leading or trailing slash, URL escapes undone, no "." or ".." segments. */
export function cleanPath(path) {
  let p = String(path ?? '');
  try { p = decodeURIComponent(p); } catch { /* a literal % */ }
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  if (parts.includes('..')) throw driveError(`Invalid path: ${p}`, 'invalid_path');
  return parts.join('/');
}

export function driveError(message, code = 'error') {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** Only code and message of a puter.js rejection (it can carry the request, token included). Its sign-in and UI
 * calls reject with `{error: '<code>', msg}`, its file calls with `{code, message}` or `{error: {code, message}}`. */
export function safeError(e, what) {
  const code = e?.code ?? e?.error?.code ?? (typeof e?.error === 'string' ? e.error : 'error');
  const message = e?.message ?? e?.error?.message ?? e?.msg ?? (typeof e === 'string' ? e : 'request failed');
  return driveError(what ? `${what}: ${message}` : message, code);
}

export function isNotFound(e) {
  const code = e?.code ?? e?.error?.code;
  return code === 'subject_does_not_exist' || code === 'not_found' || code === 'dest_does_not_exist' ||
    e?.status === 404 || /does not exist|not found/i.test(e?.message ?? '');
}

/** puter.fs times are seconds since the epoch (sometimes milliseconds); JupyterLab wants ISO strings. */
const isoOf = (t) => {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return new Date(0).toISOString();
  return new Date(n < 1e11 ? n * 1000 : n).toISOString();
};

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => Uint8Array.from(atob(b64 || ''), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();

/** The type and format JupyterLab gives a file by its name. */
export function kindOf(name, isDir) {
  if (isDir) return { type: 'directory', format: 'json', mimetype: '' };
  const ext = extOf(name);
  if (ext === '.ipynb') return { type: 'notebook', format: 'json', mimetype: MIMES['.ipynb'] };
  const mimetype = MIMES[ext] ?? (TEXT_EXTS.has(ext) ? 'text/plain' : 'application/octet-stream');
  return { type: 'file', format: TEXT_EXTS.has(ext) ? 'text' : 'base64', mimetype };
}

/** The bytes or text to write for a model JupyterLab saves. */
export function bodyOf(model) {
  const { format, content } = model;
  if (content === undefined || content === null) return '';
  if (format === 'json' || (typeof content === 'object' && !(content instanceof Uint8Array))) {
    return JSON.stringify(content, null, 1) + '\n';
  }
  if (format === 'base64') return fromBase64(content);
  return String(content);
}

export class PuterDrive {
  /**
   * @param {object} o
   * @param {object} o.fs           puter.fs, or anything with its methods
   * @param {string} o.root         absolute folder, e.g. "/alice/Data8"
   * @param {object} [o.serverSettings]
   * @param {number} [o.listTtlMs]  how long a folder's listing is kept
   * @param {number} [o.statTtlMs]  how long a file's stat is kept
   */
  constructor({ fs, root, serverSettings, listTtlMs = 10_000, statTtlMs = 1_000, name = 'workspace' }) {
    this.fs = fs;
    this.root = root.replace(/\/+$/, '');
    this.serverSettings = serverSettings;
    this.listTtlMs = listTtlMs;
    this.statTtlMs = statTtlMs;
    this._name = name;
    this._lists = new Map(); // dir -> { at, items }
    this._stats = new Map(); // path -> { at, item }
    this._chunks = new Map(); // path -> Uint8Array[] of an upload in progress
    this._fileChanged = new Signal(this);
    this._isDisposed = false;
  }

  get name() { return this._name; }
  get fileChanged() { return this._fileChanged; }
  get isDisposed() { return this._isDisposed; }
  dispose() {
    if (this._isDisposed) return;
    this._isDisposed = true;
    Signal.clearData(this);
  }

  abs(path) { return path ? `${this.root}/${path}` : this.root; }

  /** Forget cached listings and stats for a path (and its folder), after a change made elsewhere. */
  invalidate(path) {
    const p = cleanPath(path);
    this._stats.delete(p);
    this._lists.delete(p);
    this._lists.delete(dirOf(p));
  }

  /** Drop the listings of a path's folder and every folder above it (a write may have created folders). */
  _dropUp(path) {
    for (let d = dirOf(path); ; d = dirOf(d)) {
      this._lists.delete(d);
      if (d === '') break;
    }
  }

  invalidateAll() {
    this._lists.clear();
    this._stats.clear();
  }

  /** puter.fs calls, with their errors made safe and one retry on a rate limit or a server error. */
  async _call(what, fn) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const status = e?.status ?? e?.error?.status;
        const retry = attempt === 0 && (status === 429 || (status >= 500 && status < 600) || e?.code === 'too_many_requests');
        if (!retry) throw isNotFound(e) ? driveError(`${what}: not found`, 'not_found') : safeError(e, what);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  async _list(dir, { fresh = false } = {}) {
    const hit = this._lists.get(dir);
    if (!fresh && hit && Date.now() - hit.at < this.listTtlMs) return hit.items;
    const res = await this._call(`list ${dir || '/'}`, () => this.fs.readdir(this.abs(dir)));
    const items = Array.isArray(res) ? res : (res?.items ?? []);
    this._lists.set(dir, { at: Date.now(), items });
    return items;
  }

  async _stat(path, { fresh = false } = {}) {
    const hit = this._stats.get(path);
    if (!fresh && hit && Date.now() - hit.at < this.statTtlMs) return hit.item;
    const item = await this._call(`stat ${path}`, () => this.fs.stat(this.abs(path)));
    this._stats.set(path, { at: Date.now(), item });
    return item;
  }

  async _exists(path) {
    try { await this._stat(path, { fresh: true }); return true; } catch (e) {
      if (e.code === 'not_found') return false;
      throw e;
    }
  }

  _model(path, item, extra = {}) {
    const name = path ? baseOf(path) : '';
    const kind = kindOf(name, !!item?.is_dir || path === '');
    return {
      name,
      path,
      ...kind,
      created: isoOf(item?.created ?? item?.modified),
      last_modified: isoOf(item?.modified),
      size: item?.is_dir ? 0 : (item?.size ?? 0),
      writable: true,
      content: null,
      ...extra,
    };
  }

  _emit(type, oldPath, newModel) {
    this._fileChanged.emit({ type, oldValue: oldPath == null ? null : { path: oldPath }, newValue: newModel });
  }

  async get(localPath, options = {}) {
    const path = cleanPath(localPath);
    const item = path === '' ? { is_dir: true } : await this._stat(path);
    const model = this._model(path, item);
    if (!options.content) return options.format ? { ...model, format: options.format } : model;
    if (model.type === 'directory') {
      const items = await this._list(path);
      const content = items
        .filter((i) => !(path === '' && HIDDEN_AT_ROOT.has(i.name)))
        .map((i) => this._model(join(path, i.name), i));
      return { ...model, content };
    }
    const blob = await this._call(`read ${path}`, () => this.fs.read(this.abs(path)));
    const format = options.format ?? model.format;
    if (format === 'json') {
      const text = await blob.text();
      try {
        return { ...model, format: 'json', content: JSON.parse(text), size: utf8.encode(text).length };
      } catch {
        throw driveError(`${path} is not valid JSON`, 'bad_json');
      }
    }
    if (format === 'text') {
      const text = await blob.text();
      return { ...model, format: 'text', content: text, size: utf8.encode(text).length };
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { ...model, format: 'base64', content: toBase64(bytes), size: bytes.length };
  }

  async getDownloadUrl(localPath) {
    const path = cleanPath(localPath);
    const blob = await this._call(`read ${path}`, () => this.fs.read(this.abs(path)));
    return URL.createObjectURL(blob);
  }

  async _write(path, body) {
    const item = await this._call(`save ${path}`, () =>
      this.fs.write(this.abs(path), body, { overwrite: true, dedupeName: false, createMissingParents: true }));
    this._dropUp(path);
    this._stats.set(path, { at: Date.now(), item });
    return item;
  }

  async save(localPath, options = {}) {
    const path = cleanPath(localPath);
    if (!path) throw driveError('Cannot save the root folder', 'invalid_path');
    if (options.type === 'directory') {
      const item = await this._call(`mkdir ${path}`, () =>
        this.fs.mkdir(this.abs(path), { createMissingParents: true, overwrite: false, dedupeName: false }));
      this._dropUp(path);
      const model = this._model(path, { is_dir: true, ...item });
      this._emit('save', null, model);
      return model;
    }
    // A file uploaded in chunks: base64 pieces numbered 1, 2, ..., then -1 for the last.
    if (options.chunk) {
      const parts = options.chunk === 1 ? [] : (this._chunks.get(path) ?? []);
      parts.push(fromBase64(options.content));
      if (options.chunk !== -1) {
        this._chunks.set(path, parts);
        const size = parts.reduce((n, p) => n + p.length, 0);
        return this._model(path, { size, modified: Date.now() / 1000 });
      }
      this._chunks.delete(path);
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      const item = await this._write(path, all);
      const model = this._model(path, { size: all.length, ...item });
      this._emit('save', null, model);
      return model;
    }
    // A file created without content (Python's open(..., "w") through /drive): keep an existing one.
    if (options.content === undefined && (await this._exists(path))) {
      return this._model(path, await this._stat(path));
    }
    const body = bodyOf(options);
    const item = await this._write(path, body);
    const size = typeof body === 'string' ? utf8.encode(body).length : body.length;
    const model = this._model(path, { size, ...item });
    this._emit('save', null, model);
    return model;
  }

  /** The first free name of "<stem><n><suffix>" in a folder, n = "", 1, 2, ... */
  async _freeName(dir, stem, suffix, sep = '', start = 0) {
    const taken = new Set((await this._list(dir, { fresh: true })).map((i) => i.name));
    for (let n = start; ; n++) {
      const name = `${stem}${n ? `${sep}${n}` : ''}${suffix}`;
      if (!taken.has(name)) return name;
    }
  }

  async newUntitled(options = {}) {
    const dir = cleanPath(options.path ?? '');
    const type = options.type ?? 'notebook';
    let name;
    if (type === 'directory') {
      name = await this._freeName(dir, 'Untitled Folder', '', ' ');
      const model = await this.save(join(dir, name), { type: 'directory' });
      this._emit('new', null, model);
      return model;
    }
    if (type === 'notebook') {
      name = await this._freeName(dir, 'Untitled', '.ipynb');
      const path = join(dir, name);
      const item = await this._write(path, bodyOf({ format: 'json', content: EMPTY_NOTEBOOK }));
      const model = this._model(path, item);
      this._emit('new', null, model);
      return model;
    }
    let ext = options.ext ?? '.txt';
    if (ext && !ext.startsWith('.')) ext = `.${ext}`;
    name = await this._freeName(dir, 'untitled', ext);
    const path = join(dir, name);
    const item = await this._write(path, '');
    const model = this._model(path, item);
    this._emit('new', null, model);
    return model;
  }

  async delete(localPath) {
    const path = cleanPath(localPath);
    if (!path) throw driveError('Cannot delete the root folder', 'invalid_path');
    await this._call(`delete ${path}`, () => this.fs.delete(this.abs(path), { recursive: true }));
    await this.fs.delete(this.abs(join(CHECKPOINTS, path)), { recursive: true }).catch(() => {});
    this._forget(path);
    this._emit('delete', path, null);
  }

  _forget(path) {
    this._lists.delete(path);
    this._lists.delete(dirOf(path));
    for (const k of [...this._stats.keys()]) if (k === path || k.startsWith(`${path}/`)) this._stats.delete(k);
    for (const k of [...this._lists.keys()]) if (k.startsWith(`${path}/`)) this._lists.delete(k);
  }

  async rename(oldLocalPath, newLocalPath) {
    const from = cleanPath(oldLocalPath), to = cleanPath(newLocalPath);
    if (!from || !to) throw driveError('Cannot rename the root folder', 'invalid_path');
    if (from === to) return this.get(to);
    if (await this._exists(to)) throw driveError(`File already exists: ${to}`, 'exists');
    const item = await this._call(`rename ${from}`, () =>
      this.fs.move(this.abs(from), this.abs(dirOf(to)), { newName: baseOf(to), overwrite: false }));
    await this.fs.delete(this.abs(join(CHECKPOINTS, from)), { recursive: true }).catch(() => {});
    this._forget(from);
    this._dropUp(to);
    const model = this._model(to, item?.is_dir !== undefined ? item : await this._stat(to, { fresh: true }));
    this._emit('rename', from, model);
    return model;
  }

  async copy(localPath, toLocalDir) {
    const from = cleanPath(localPath), toDir = cleanPath(toLocalDir);
    const name = baseOf(from), ext = extOf(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    const fixed = await this._freeName(toDir, `${stem}-Copy`, ext, '', 1);
    const item = await this._call(`copy ${from}`, () =>
      this.fs.copy(this.abs(from), this.abs(toDir), { newName: fixed, overwrite: false }));
    const to = join(toDir, fixed);
    this._lists.delete(toDir);
    const one = Array.isArray(item) ? item[0] : item;
    const model = this._model(to, one?.copied ?? one ?? (await this._stat(to, { fresh: true })));
    this._emit('new', null, model);
    return model;
  }

  _checkpoint(path) { return join(CHECKPOINTS, path); }

  async createCheckpoint(localPath) {
    const path = cleanPath(localPath);
    const blob = await this._call(`read ${path}`, () => this.fs.read(this.abs(path)));
    const item = await this._call(`checkpoint ${path}`, () =>
      this.fs.write(this.abs(this._checkpoint(path)), blob, { overwrite: true, dedupeName: false, createMissingParents: true }));
    return { id: 'checkpoint', last_modified: isoOf(item?.modified ?? Date.now() / 1000) };
  }

  async listCheckpoints(localPath) {
    const path = cleanPath(localPath);
    try {
      const item = await this.fs.stat(this.abs(this._checkpoint(path)));
      return [{ id: 'checkpoint', last_modified: isoOf(item?.modified) }];
    } catch (e) {
      if (isNotFound(e)) return [];
      throw safeError(e, `checkpoints of ${path}`);
    }
  }

  async restoreCheckpoint(localPath, checkpointID) {
    const path = cleanPath(localPath);
    const blob = await this._call(`read checkpoint of ${path}`, () => this.fs.read(this.abs(this._checkpoint(path))));
    await this._write(path, blob);
  }

  async deleteCheckpoint(localPath, checkpointID) {
    const path = cleanPath(localPath);
    await this.fs.delete(this.abs(this._checkpoint(path)), { recursive: true }).catch((e) => {
      if (!isNotFound(e)) throw safeError(e, `delete checkpoint of ${path}`);
    });
  }
}
