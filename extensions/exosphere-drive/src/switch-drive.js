// The course's default drive: browser storage (JupyterLite's own BrowserStorageDrive, the same storage as before
// this extension) until the student signs in, then their Workspace files (PuterDrive). JupyterLab and the Python
// kernel's /drive both go through it, so they see the same files either way.
//
// While signed in, a save that can't reach Exosphere Workspace goes to browser storage instead and is remembered; it's
// sent on the next save that gets through, or when the browser comes back online.
//
// Large course files aren't copied into the Data8 folder (seed.js): while signed in, the drive lists and reads them
// from the course site until the student saves a copy of their own.
import { Signal } from '@lumino/signaling';

import { cleanPath, dirOf, driveError, isNotFound } from './puter-drive.js';

const PENDING_KEY = 'exosphere-drive:pending';
const COURSE_ONLY = 'This file comes with the course, so it can\'t be deleted, renamed or copied. Open it and save it ' +
  'to keep a copy of your own.';

export function isNetworkError(e) {
  const m = `${e?.message ?? ''}`;
  return (typeof navigator !== 'undefined' && navigator.onLine === false) ||
    /failed to fetch|networkerror|network error|load failed|timed? ?out/i.test(m);
}

export class SwitchDrive {
  /**
   * @param {object} browser   the browser-storage drive (Contents.IDrive)
   * @param {object} [store]   where pending paths are kept (localStorage, or a fake in tests)
   */
  constructor(browser, store = globalThis.localStorage) {
    this.browser = browser;
    this.current = browser;
    this.workspace = null;
    /** Large course files, read from the course site while signed in (paths). */
    this.courseOnly = new Set();
    this.store = store;
    this.state = { mode: 'browser', user: null, note: '' };
    this._fileChanged = new Signal(this);
    this._stateChanged = new Signal(this);
    this._isDisposed = false;
    browser.fileChanged.connect(this._relay, this);
    if (typeof addEventListener === 'function') addEventListener('online', () => void this.flush());
  }

  _relay(sender, args) {
    if (sender === this.current) this._fileChanged.emit(args);
  }

  get name() { return this.browser.name; }
  get serverSettings() { return this.browser.serverSettings; }
  get contentProviderRegistry() { return this.current === this.browser ? this.browser.contentProviderRegistry : undefined; }
  get sharedModelFactory() { return this.current.sharedModelFactory; }
  get fileChanged() { return this._fileChanged; }
  /** {mode: 'browser' | 'workspace' | 'offline', user, note} for the sign-in control. */
  get stateChanged() { return this._stateChanged; }
  get isDisposed() { return this._isDisposed; }
  dispose() {
    if (this._isDisposed) return;
    this._isDisposed = true;
    Signal.clearData(this);
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this._stateChanged.emit(this.state);
  }

  /** Use the student's Workspace files from now on; `courseOnly` lists the course files left on the course site. */
  useWorkspace(drive, user, courseOnly = []) {
    this.courseOnly = new Set(courseOnly.map(cleanPath));
    if (this.workspace && this.workspace !== drive) this.workspace.fileChanged.disconnect(this._relay, this);
    this.workspace = drive;
    drive.fileChanged.connect(this._relay, this);
    this.current = drive;
    this.setState({ mode: 'workspace', user, note: '' });
    this._fileChanged.emit({ type: 'new', oldValue: null, newValue: { path: '', type: 'directory' } });
    void this.flush();
  }

  /** Back to this browser's storage (signed out). */
  useBrowser(note = '') {
    this.current = this.browser;
    this.setState({ mode: 'browser', user: null, note });
    this._fileChanged.emit({ type: 'new', oldValue: null, newValue: { path: '', type: 'directory' } });
  }

  _pending() {
    try { return JSON.parse(this.store?.getItem(PENDING_KEY) || '[]'); } catch { return []; }
  }

  _setPending(paths) {
    try {
      if (paths.length) this.store?.setItem(PENDING_KEY, JSON.stringify(paths));
      else this.store?.removeItem(PENDING_KEY);
    } catch { /* storage full or off: the copy in browser storage is still there */ }
  }

  /** Send saves kept in browser storage while Exosphere Workspace was out of reach. */
  async flush() {
    if (!this.workspace || this.current !== this.workspace || this._flushing) return;
    const pending = this._pending();
    if (!pending.length) return;
    this._flushing = true;
    try {
      const left = [];
      for (const path of pending) {
        try {
          const model = await this.browser.get(path, { content: true });
          await this.workspace.save(path, { type: model.type, format: model.format, content: model.content });
        } catch (e) {
          if (isNetworkError(e)) { left.push(path); continue; }
          // Gone from browser storage, or refused by Exosphere Workspace for good: nothing more to send.
        }
      }
      this._setPending(left);
      this.setState(left.length
        ? { mode: 'offline', note: `${left.length} file(s) saved in this browser only` }
        : { mode: 'workspace', note: '' });
    } finally {
      this._flushing = false;
    }
  }

  /** A large course file the student has no copy of in their Workspace files: it lives on the course site only. */
  _courseOnly(path, e) {
    return this.current === this.workspace && !!this.workspace && isNotFound(e) && this.courseOnly.has(cleanPath(path));
  }

  async get(path, options) {
    if (this.current !== this.workspace || !this.workspace) return this.current.get(path, options);
    let model;
    try {
      model = await this.workspace.get(path, options);
    } catch (e) {
      if (this._courseOnly(path, e)) return this.browser.get(path, options);
      throw e;
    }
    if (model.type !== 'directory' || !Array.isArray(model.content)) return model;
    // Add the folder's large course files the student has no copy of.
    const have = new Set(model.content.map((i) => i.path));
    const missing = [...this.courseOnly].filter((p) => dirOf(p) === model.path && !have.has(p));
    if (!missing.length) return model;
    const course = await this.browser.get(model.path, { content: true }).catch(() => null);
    const extra = (course?.content ?? []).filter((i) => missing.includes(i.path));
    return { ...model, content: [...model.content, ...extra] };
  }

  async getDownloadUrl(path) {
    try {
      return await this.current.getDownloadUrl(path);
    } catch (e) {
      if (this._courseOnly(path, e)) return this.browser.getDownloadUrl(path);
      throw e;
    }
  }

  async _notCourseOnly(path, op) {
    try {
      return await op();
    } catch (e) {
      if (this._courseOnly(path, e)) throw driveError(COURSE_ONLY, 'course_file');
      throw e;
    }
  }

  newUntitled(options) { return this.current.newUntitled(options); }
  delete(path) { return this._notCourseOnly(path, () => this.current.delete(path)); }
  rename(from, to) { return this._notCourseOnly(from, () => this.current.rename(from, to)); }
  copy(path, toDir) { return this._notCourseOnly(path, () => this.current.copy(path, toDir)); }
  createCheckpoint(path) { return this.current.createCheckpoint(path); }
  listCheckpoints(path) { return this.current.listCheckpoints(path); }
  restoreCheckpoint(path, id) { return this.current.restoreCheckpoint(path, id); }
  deleteCheckpoint(path, id) { return this.current.deleteCheckpoint(path, id); }

  async save(path, options = {}) {
    if (this.current !== this.workspace || !this.workspace) return this.current.save(path, options);
    try {
      const model = await this.workspace.save(path, options);
      if (this.state.mode === 'offline' || this._pending().length) void this.flush();
      return model;
    } catch (e) {
      if (!isNetworkError(e) || options.chunk) throw e;
      // Out of reach: keep it in this browser and send it later.
      const model = await this.browser.save(path, options);
      const pending = this._pending();
      if (!pending.includes(model.path)) this._setPending([...pending, model.path]);
      this.setState({ mode: 'offline', note: 'Exosphere Workspace is out of reach: saved in this browser for now' });
      return model;
    }
  }
}
