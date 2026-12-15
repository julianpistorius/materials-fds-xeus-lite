// An in-memory stand-in for puter.fs (the methods PuterDrive and seed.js use), with puter.fs's habits: times in
// seconds, a 404-like error for a missing path, write's createMissingParents and overwrite, move's newName.
const enc = new TextEncoder();

export class FakeFs {
  constructor({ clock } = {}) {
    this.nodes = new Map([['/', { is_dir: true, t: 1 }]]);
    this.t = 1_700_000_000;
    this.clock = clock ?? (() => ++this.t);
    this.calls = [];
    this.failNext = null; // an error the next call throws
  }

  _count(op) {
    this.calls.push(op);
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
  }

  static parent(p) { return p.slice(0, p.lastIndexOf('/')) || '/'; }
  static name(p) { return p.slice(p.lastIndexOf('/') + 1); }
  notFound(p) { return Object.assign(new Error(`${p} does not exist`), { code: 'subject_does_not_exist', status: 404 }); }

  item(p) {
    const n = this.nodes.get(p);
    if (!n) throw this.notFound(p);
    return { name: FakeFs.name(p), path: p, is_dir: n.is_dir, size: n.data?.length ?? 0, modified: n.t, created: n.c ?? n.t, uid: `uid${p}` };
  }

  mkdirs(p) {
    if (p === '/' || this.nodes.has(p)) return;
    this.mkdirs(FakeFs.parent(p));
    const t = this.clock();
    this.nodes.set(p, { is_dir: true, t, c: t });
  }

  async readdir(p) {
    this._count('readdir');
    const n = this.nodes.get(p);
    if (!n?.is_dir) throw this.notFound(p);
    return [...this.nodes.keys()].filter((k) => k !== p && FakeFs.parent(k) === p).map((k) => this.item(k));
  }

  async stat(p) { this._count('stat'); return this.item(p); }

  async read(p) {
    this._count('read');
    const n = this.nodes.get(p);
    if (!n || n.is_dir) throw this.notFound(p);
    return new Blob([n.data]);
  }

  async _bytes(data) {
    if (typeof data === 'string') return enc.encode(data);
    if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    throw new Error('bad data');
  }

  async write(p, data, opts = {}) {
    this._count('write');
    const parent = FakeFs.parent(p);
    if (!this.nodes.has(parent)) {
      if (!opts.createMissingParents) throw this.notFound(parent);
      this.mkdirs(parent);
    }
    const old = this.nodes.get(p);
    if (old && opts.overwrite === false) throw Object.assign(new Error('exists'), { code: 'item_with_same_name_exists' });
    const t = this.clock();
    this.nodes.set(p, { is_dir: false, data: await this._bytes(data), t, c: old?.c ?? t });
    return this.item(p);
  }

  async upload(files, dir, opts = {}) {
    this._count('upload');
    for (const f of files) {
      if (this.nodes.has(`${dir}/${f.finalPath}`) && opts.overwrite === false) throw Object.assign(new Error('exists'), { code: 'item_with_same_name_exists' });
    }
    const out = [];
    for (const f of files) {
      const p = `${dir}/${f.finalPath}`;
      this.mkdirs(FakeFs.parent(p));
      const t = this.clock();
      this.nodes.set(p, { is_dir: false, data: await this._bytes(f), t, c: t });
      out.push(this.item(p));
    }
    return out;
  }

  async mkdir(p, opts = {}) {
    this._count('mkdir');
    if (this.nodes.has(p)) throw Object.assign(new Error('exists'), { code: 'item_with_same_name_exists' });
    if (!this.nodes.has(FakeFs.parent(p)) && !opts.createMissingParents) throw this.notFound(FakeFs.parent(p));
    this.mkdirs(p);
    return this.item(p);
  }

  async delete(p) {
    this._count('delete');
    if (!this.nodes.has(p)) throw this.notFound(p);
    for (const k of [...this.nodes.keys()]) if (k === p || k.startsWith(`${p}/`)) this.nodes.delete(k);
  }

  async move(src, destDir, opts = {}) {
    this._count('move');
    if (!this.nodes.has(src)) throw this.notFound(src);
    if (!this.nodes.get(destDir)?.is_dir) throw this.notFound(destDir);
    const to = `${destDir}/${opts.newName ?? FakeFs.name(src)}`;
    if (this.nodes.has(to)) throw Object.assign(new Error('exists'), { code: 'item_with_same_name_exists' });
    for (const k of [...this.nodes.keys()]) {
      if (k === src || k.startsWith(`${src}/`)) {
        this.nodes.set(to + k.slice(src.length), this.nodes.get(k));
        this.nodes.delete(k);
      }
    }
    return this.item(to);
  }

  async copy(src, destDir, opts = {}) {
    this._count('copy');
    const n = this.nodes.get(src);
    if (!n) throw this.notFound(src);
    const to = `${destDir}/${opts.newName ?? FakeFs.name(src)}`;
    const t = this.clock();
    this.nodes.set(to, { ...n, t, c: t });
    return [{ copied: this.item(to) }];
  }

  /** Test helper: a file's text. */
  text(p) { return new TextDecoder().decode(this.nodes.get(p).data); }
  has(p) { return this.nodes.has(p); }
}
