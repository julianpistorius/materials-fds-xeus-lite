// Unit tests of the drive, the course copy and the switch, against FakeFs (node --test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeFs } from './fake-fs.mjs';
import { PuterDrive, EMPTY_NOTEBOOK, cleanPath, safeError } from '../src/puter-drive.js';
import { copyCourse } from '../src/seed.js';
import { SwitchDrive } from '../src/switch-drive.js';
import { accountGate, connect, signInError } from '../src/connect.js';

const ROOT = '/alice/Data8';
const nb = (src) => ({ ...EMPTY_NOTEBOOK, cells: [{ cell_type: 'code', source: src, metadata: {}, outputs: [], execution_count: null }] });

function setup(opts = {}) {
  const fs = new FakeFs();
  fs.mkdirs(ROOT);
  const drive = new PuterDrive({ fs, root: ROOT, ...opts });
  const events = [];
  drive.fileChanged.connect((_, a) => events.push(a));
  return { fs, drive, events };
}

test('paths: slashes, escapes and .. ', () => {
  assert.equal(cleanPath('/lab/lab01/'), 'lab/lab01');
  assert.equal(cleanPath('a%20b/c.ipynb'), 'a b/c.ipynb');
  assert.equal(cleanPath(''), '');
  assert.throws(() => cleanPath('lab/../../bob'), /Invalid path/);
});

test('save and get a notebook, a text file and a binary file', async () => {
  const { fs, drive, events } = setup();
  const m = await drive.save('lab/lab01/lab01.ipynb', { type: 'notebook', format: 'json', content: nb('print(1)') });
  assert.equal(m.type, 'notebook');
  assert.equal(m.content, null);
  assert.ok(fs.has(`${ROOT}/lab/lab01/lab01.ipynb`), 'parents created');
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab/lab01/lab01.ipynb`)), nb('print(1)'));
  const got = await drive.get('lab/lab01/lab01.ipynb', { content: true });
  assert.equal(got.format, 'json');
  assert.deepEqual(got.content, nb('print(1)'));
  assert.equal(events.at(-1).type, 'save');

  await drive.save('notes.txt', { type: 'file', format: 'text', content: 'héllo' });
  assert.equal((await drive.get('notes.txt', { content: true })).content, 'héllo');

  const bytes = Uint8Array.from([0, 255, 1, 2, 128]);
  await drive.save('pic.png', { type: 'file', format: 'base64', content: Buffer.from(bytes).toString('base64') });
  const pic = await drive.get('pic.png', { content: true });
  assert.equal(pic.format, 'base64');
  assert.deepEqual(Buffer.from(pic.content, 'base64'), Buffer.from(bytes));
  assert.equal(pic.size, 5);
  // Asked for text, a .txt comes as text; asked for base64, as base64.
  assert.equal((await drive.get('notes.txt', { content: true, format: 'base64' })).format, 'base64');
});

test('a missing file is a not_found error', async () => {
  const { drive } = setup();
  await assert.rejects(drive.get('nope.ipynb'), (e) => e.code === 'not_found');
});

test('listings: hidden files at the root, cached until invalidated', async () => {
  const { fs, drive } = setup({ listTtlMs: 60_000 });
  await drive.save('a.ipynb', { format: 'json', content: nb('') });
  await drive.createCheckpoint('a.ipynb');
  await fs.write(`${ROOT}/.course-files.json`, '{"copied":[]}', {});
  const root = await drive.get('', { content: true });
  assert.deepEqual(root.content.map((m) => m.name), ['a.ipynb']);
  assert.equal(root.type, 'directory');
  // Someone else adds a file: the cached listing doesn't show it until invalidated (puter.events) or expired.
  await fs.write(`${ROOT}/b.ipynb`, JSON.stringify(nb('')), {});
  assert.equal((await drive.get('', { content: true })).content.length, 1);
  drive.invalidate('b.ipynb');
  assert.deepEqual((await drive.get('', { content: true })).content.map((m) => m.name).sort(), ['a.ipynb', 'b.ipynb']);
});

test('a file\'s get sees another tab\'s save (for JupyterLab\'s conflict check)', async () => {
  const { fs, drive } = setup({ statTtlMs: 0 });
  const first = await drive.save('a.ipynb', { format: 'json', content: nb('1') });
  await fs.write(`${ROOT}/a.ipynb`, JSON.stringify(nb('2')), {}); // the other tab
  const now = await drive.get('a.ipynb');
  assert.ok(now.last_modified > first.last_modified);
});

test('new untitled notebooks, folders and files take free names', async () => {
  const { drive, events } = setup();
  assert.equal((await drive.newUntitled({ type: 'notebook' })).path, 'Untitled.ipynb');
  assert.equal((await drive.newUntitled({ type: 'notebook' })).path, 'Untitled1.ipynb');
  assert.equal((await drive.newUntitled({ type: 'directory' })).path, 'Untitled Folder');
  assert.equal((await drive.newUntitled({ type: 'directory' })).path, 'Untitled Folder 1');
  assert.equal((await drive.newUntitled({ path: 'Untitled Folder', type: 'file', ext: 'py' })).path, 'Untitled Folder/untitled.py');
  const got = await drive.get('Untitled.ipynb', { content: true });
  assert.deepEqual(got.content, EMPTY_NOTEBOOK);
  assert.ok(events.some((e) => e.type === 'new' && e.newValue.path === 'Untitled1.ipynb'));
});

test('rename moves a file or folder, refuses to overwrite, and says so', async () => {
  const { fs, drive, events } = setup();
  await drive.save('lab/a.ipynb', { format: 'json', content: nb('a') });
  await drive.save('lab/b.ipynb', { format: 'json', content: nb('b') });
  const m = await drive.rename('lab/a.ipynb', 'lab/c.ipynb');
  assert.equal(m.path, 'lab/c.ipynb');
  assert.ok(!fs.has(`${ROOT}/lab/a.ipynb`) && fs.has(`${ROOT}/lab/c.ipynb`));
  assert.deepEqual(events.at(-1), { type: 'rename', oldValue: { path: 'lab/a.ipynb' }, newValue: m });
  await assert.rejects(drive.rename('lab/c.ipynb', 'lab/b.ipynb'), /already exists/);
  await drive.save('hw', { type: 'directory' });
  await drive.rename('lab', 'hw/lab');
  assert.ok(fs.has(`${ROOT}/hw/lab/b.ipynb`));
  assert.equal((await drive.get('hw/lab', { content: true })).content.length, 2);
});

test('delete removes folders with what is inside, and the checkpoint', async () => {
  const { fs, drive, events } = setup();
  await drive.save('lab/x/a.ipynb', { format: 'json', content: nb('a') });
  await drive.createCheckpoint('lab/x/a.ipynb');
  await drive.delete('lab/x/a.ipynb');
  assert.ok(!fs.has(`${ROOT}/lab/x/a.ipynb`) && !fs.has(`${ROOT}/.checkpoints/lab/x/a.ipynb`));
  await drive.delete('lab');
  assert.ok(!fs.has(`${ROOT}/lab`));
  assert.deepEqual(events.at(-1), { type: 'delete', oldValue: { path: 'lab' }, newValue: null });
  await assert.rejects(drive.delete(''), /root/);
});

test('copy names the copy like Jupyter does', async () => {
  const { drive } = setup();
  await drive.save('a.ipynb', { format: 'json', content: nb('a') });
  assert.equal((await drive.copy('a.ipynb', '')).path, 'a-Copy1.ipynb');
  assert.equal((await drive.copy('a.ipynb', '')).path, 'a-Copy2.ipynb');
});

test('one checkpoint per file: create, list, restore, delete', async () => {
  const { drive } = setup();
  await drive.save('a.ipynb', { format: 'json', content: nb('v1') });
  assert.deepEqual(await drive.listCheckpoints('a.ipynb'), []);
  const cp = await drive.createCheckpoint('a.ipynb');
  assert.equal(cp.id, 'checkpoint');
  await drive.save('a.ipynb', { format: 'json', content: nb('v2') });
  assert.equal((await drive.listCheckpoints('a.ipynb')).length, 1);
  await drive.restoreCheckpoint('a.ipynb', 'checkpoint');
  assert.deepEqual((await drive.get('a.ipynb', { content: true })).content, nb('v1'));
  await drive.deleteCheckpoint('a.ipynb', 'checkpoint');
  assert.deepEqual(await drive.listCheckpoints('a.ipynb'), []);
});

test('chunked uploads are written once, at the last chunk', async () => {
  const { fs, drive } = setup();
  const b64 = (s) => Buffer.from(s).toString('base64');
  await drive.save('big.csv', { type: 'file', format: 'base64', content: b64('a,b\n'), chunk: 1 });
  await drive.save('big.csv', { type: 'file', format: 'base64', content: b64('1,2\n'), chunk: 2 });
  assert.ok(!fs.has(`${ROOT}/big.csv`));
  await drive.save('big.csv', { type: 'file', format: 'base64', content: b64('3,4\n'), chunk: -1 });
  assert.equal(fs.text(`${ROOT}/big.csv`), 'a,b\n1,2\n3,4\n');
  assert.equal(fs.calls.filter((c) => c === 'write').length, 1);
});

test('a file made without content (Python open "w" through /drive) keeps an existing one', async () => {
  const { fs, drive } = setup();
  await drive.save('data.txt', { type: 'file' });
  assert.equal(fs.text(`${ROOT}/data.txt`), '');
  await drive.save('data.txt', { type: 'file', format: 'text', content: 'x' });
  await drive.save('data.txt', { type: 'file' });
  assert.equal(fs.text(`${ROOT}/data.txt`), 'x');
});

test('errors carry code and message only, never the request (it can hold a token)', async () => {
  const { fs, drive } = setup();
  fs.failNext = { code: 'forbidden', message: 'Permission denied', _puterReq: { _sentAuthToken: 'eyJsecret' } };
  const e = await drive.get('x.ipynb').catch((err) => err);
  assert.equal(e.code, 'forbidden');
  assert.ok(!JSON.stringify(e).includes('eyJ') && !String(e.message).includes('eyJ'));
  assert.ok(!JSON.stringify(safeError({ auth_token: 'eyJx', message: 'm' })).includes('eyJ'));
});

test('a rate-limited call is retried once', async () => {
  const { fs, drive } = setup();
  await drive.save('a.txt', { format: 'text', content: 'a' });
  fs.failNext = { status: 429, message: 'Too many requests' };
  assert.equal((await drive.get('a.txt', { content: true })).content, 'a');
});

// -- the course copy ------------------------------------------------------------------------

function course() {
  const fs = new FakeFs();
  const src = new PuterDrive({ fs, root: '/site/files' });
  fs.mkdirs('/site/files');
  return { fs, src };
}

test('first sign-in copies the course; existing files are kept; deleted ones stay deleted', async () => {
  const c = course();
  await c.src.save('lab/lab01/lab01.ipynb', { format: 'json', content: nb('course 1') });
  await c.src.save('lab/lab02/lab02.ipynb', { format: 'json', content: nb('course 2') });
  await c.src.save('README.md', { format: 'text', content: '# Data 8' });
  const { fs, drive } = setup();
  await drive.save('lab/lab01/lab01.ipynb', { format: 'json', content: nb('my work') }); // from an earlier term

  let r = await copyCourse({ source: c.src, target: drive });
  assert.deepEqual(r, { copied: 2, already: 1, large: [] });
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab/lab01/lab01.ipynb`)), nb('my work'), 'not overwritten');
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab/lab02/lab02.ipynb`)), nb('course 2'));
  assert.equal(fs.text(`${ROOT}/README.md`), '# Data 8');
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/.course-files.json`)).copied,
    ['README.md', 'lab/lab01/lab01.ipynb', 'lab/lab02/lab02.ipynb']);
  assert.equal(fs.calls.filter((x) => x === 'upload').length, 1, 'one batch');

  // The student deletes a notebook; the next start copies nothing and lists nothing.
  await drive.delete('lab/lab02/lab02.ipynb');
  fs.calls.length = 0;
  r = await copyCourse({ source: c.src, target: drive });
  assert.equal(r.copied, 0);
  assert.ok(!fs.has(`${ROOT}/lab/lab02/lab02.ipynb`));
  assert.ok(!fs.calls.includes('readdir') && !fs.calls.includes('upload'), 'no walk when nothing is new');

  // A later build of the course adds a notebook: only that one comes.
  await c.src.save('lab/lab03/lab03.ipynb', { format: 'json', content: nb('course 3') });
  r = await copyCourse({ source: c.src, target: drive });
  assert.equal(r.copied, 1);
  assert.ok(fs.has(`${ROOT}/lab/lab03/lab03.ipynb`) && !fs.has(`${ROOT}/lab/lab02/lab02.ipynb`));
});

// -- the switch ----------------------------------------------------------------------------

class MemStore {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.get(k) ?? null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

test('switch: browser storage until signed in, then Exosphere Workspace; offline saves go to the browser and are sent later', async () => {
  const b = new FakeFs(); b.mkdirs('/browser');
  const browser = new PuterDrive({ fs: b, root: '/browser', name: 'BrowserStorage' });
  const sw = new SwitchDrive(browser, new MemStore());
  const seen = [];
  sw.fileChanged.connect((_, a) => seen.push(a.type));
  await sw.save('lab.ipynb', { format: 'json', content: nb('offline work') });
  assert.ok(b.has('/browser/lab.ipynb'));

  const { fs, drive } = setup();
  sw.useWorkspace(drive, 'alice');
  assert.equal(sw.state.mode, 'workspace');
  await sw.save('lab.ipynb', { format: 'json', content: nb('signed in') });
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab.ipynb`)), nb('signed in'));
  assert.ok(seen.includes('save'));

  fs.failNext = new TypeError('Failed to fetch');
  await sw.save('lab.ipynb', { format: 'json', content: nb('on the train') });
  assert.equal(sw.state.mode, 'offline');
  assert.deepEqual(JSON.parse(b.text('/browser/lab.ipynb')), nb('on the train'));
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab.ipynb`)), nb('signed in'));

  await sw.save('other.ipynb', { format: 'json', content: nb('back online') });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/lab.ipynb`)), nb('on the train'), 'pending save sent');
  assert.equal(sw.state.mode, 'workspace');

  sw.useBrowser();
  assert.equal((await sw.get('', { content: true })).content.length, 1, 'browser storage again');
});

test('large course files stay on the course site: listed and read from there until the student saves their own', async () => {
  const c = course();
  await c.src.save('hw/hw03/hw03.ipynb', { format: 'json', content: nb('hw') });
  await c.src.save('hw/hw03/boston.csv', { format: 'text', content: 'x'.repeat(2000) });
  const { fs, drive } = setup();
  const r = await copyCourse({ source: c.src, target: drive, limit: 1000 });
  assert.deepEqual(r, { copied: 1, already: 0, large: ['hw/hw03/boston.csv'] });
  assert.ok(fs.has(`${ROOT}/hw/hw03/hw03.ipynb`) && !fs.has(`${ROOT}/hw/hw03/boston.csv`), 'only the small file copied');
  assert.deepEqual(JSON.parse(fs.text(`${ROOT}/.course-files.json`)).copied, ['hw/hw03/hw03.ipynb']);

  const sw = new SwitchDrive(c.src, new MemStore());
  sw.useWorkspace(drive, 'alice', r.large);
  const names = async () => (await sw.get('hw/hw03', { content: true })).content.map((i) => i.name).sort();
  assert.deepEqual(await names(), ['boston.csv', 'hw03.ipynb']);
  assert.equal((await sw.get('hw/hw03/boston.csv', { content: true })).content, 'x'.repeat(2000));
  assert.equal((await sw.get('/hw/hw03/boston.csv')).size, 2000, 'a stat (Python) works too');
  assert.match(await sw.getDownloadUrl('hw/hw03/boston.csv'), /^blob:/);
  await assert.rejects(sw.delete('hw/hw03/boston.csv'), (e) => e.code === 'course_file');
  await assert.rejects(sw.rename('hw/hw03/boston.csv', 'hw/hw03/b.csv'), (e) => e.code === 'course_file');
  await assert.rejects(sw.copy('hw/hw03/boston.csv', 'hw/hw03'), (e) => e.code === 'course_file');
  await assert.rejects(sw.get('hw/hw03/nope.csv'), (e) => e.code === 'not_found', 'other files: not found as before');

  // Saving it makes the student's own copy, which wins from then on.
  await sw.save('hw/hw03/boston.csv', { format: 'text', content: 'mine' });
  assert.equal(fs.text(`${ROOT}/hw/hw03/boston.csv`), 'mine');
  assert.equal((await sw.get('hw/hw03/boston.csv', { content: true })).content, 'mine');
  assert.deepEqual(await names(), ['boston.csv', 'hw03.ipynb'], 'listed once');
  await sw.rename('hw/hw03/boston.csv', 'hw/hw03/mine.csv');
  assert.deepEqual(await names(), ['boston.csv', 'hw03.ipynb', 'mine.csv'], 'the course file shows again');
});

test('a sign-in popup that closes, is blocked or ends without an account says so plainly', () => {
  const closed = signInError({ error: 'auth_window_closed', msg: 'Authentication window was closed by the user without completing the process.' });
  assert.equal(closed.code, 'auth_window_closed');
  assert.match(closed.message, /sign-in window closed before you finished/);
  const refused = signInError({ success: false, token: null });
  assert.equal(refused.code, 'not_signed_in');
  assert.match(refused.message, /didn't sign the course in/);
  assert.match(signInError({ error: 'popup_blocked', msg: 'blocked' }).message, /blocked the sign-in window/);
  assert.equal(signInError({ error: 'auth_timeout', msg: 'Timed out waiting for the sign-in to finish.' }).message,
    'Sign-in did not finish: Timed out waiting for the sign-in to finish.');
  assert.equal(safeError({ error: 'x_code', msg: 'x happened' }).code, 'x_code');
  assert.equal(safeError({ error: 'x_code', msg: 'x happened' }).message, 'x happened');
});

test('an account that must still confirm its email is signed out with what to do, before any file call', async () => {
  assert.equal(accountGate({ requires_email_confirmation: true, email_confirmed: false }), 'confirm your email address');
  assert.equal(accountGate({ requires_email_confirmation: true, email_confirmed: true }), '');
  assert.equal(accountGate({ requires_phone_verification: true }), 'verify your phone number');
  // The Workspace's own order: card before email for an email-gate-last account, a new password after everything.
  const both = { requires_email_confirmation: true, email_confirmed: false, requires_card_verification: true };
  assert.equal(accountGate(both), 'confirm your email address');
  assert.equal(accountGate({ ...both, email_gate_last: true }), 'verify your card');
  assert.equal(accountGate({ requires_password_change: true, requires_phone_verification: true }), 'verify your phone number');
  assert.equal(accountGate({ requires_password_change: true }), 'set a new password');
  const calls = [];
  let token = 'tok';
  const puter = {
    env: 'web',
    defaultGUIOrigin: 'https://ws.exosphere.app',
    auth: {
      isSignedIn: () => !!token,
      getUser: async () => ({ username: 'newbie', requires_email_confirmation: true, email_confirmed: false }),
      signOut: async () => { calls.push('signOut'); token = null; },
    },
    fs: { stat: async (p) => { calls.push(`stat ${p}`); throw { code: 'email_confirmation_required' }; } },
  };
  const drive = { setState: (s) => calls.push(`setState ${JSON.stringify(s)}`) };
  const e = await connect(drive, { puter, folder: 'Data8', interactive: true }).catch((err) => err);
  assert.equal(e.code, 'account_not_ready');
  assert.equal(e.message, "Your Exosphere Workspace account isn't ready: confirm your email address at ws.exosphere.app, then sign in again");
  assert.deepEqual(calls, ['signOut']);
  assert.equal(puter.auth.isSignedIn(), false);
});
