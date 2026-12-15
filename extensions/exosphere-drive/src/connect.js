// Loading puter.js from Exosphere Workspace, signing in, getting the student's permission for ~/Data8, copying the
// course there and switching the drive over. Separate from index.js so it can be tested without JupyterLab.
import { PuterDrive, cleanPath, safeError } from './puter-drive.js';
import { copyCourse } from './seed.js';

/** Exosphere Workspace's puter.js; it knows the Workspace's own addresses. */
export const PUTER_JS = 'https://js.ws.exosphere.app/v2/';

let loading = null;

/** Loads puter.js once; rejects after `timeoutMs` (offline, or Exosphere Workspace down). */
export function loadPuter(url = PUTER_JS, timeoutMs = 10_000) {
  if (globalThis.puter?.fs) return Promise.resolve(globalThis.puter);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    const t = setTimeout(() => reject(new Error('Exosphere Workspace took too long to answer')), timeoutMs);
    s.src = url;
    s.async = true;
    s.onload = () => {
      clearTimeout(t);
      globalThis.puter?.fs ? resolve(globalThis.puter) : reject(new Error('Exosphere Workspace did not load'));
    };
    s.onerror = () => { clearTimeout(t); reject(new Error('could not reach Exosphere Workspace')); };
    document.head.append(s);
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

/** Folder in the student's home where the course and their work live. */
export const rootOf = (username, folder) => `/${username}/${cleanPath(folder)}`;

/**
 * Connects the drive to the student's files if it can without asking (signed in, permission already given), or,
 * with `interactive`, asks: sign in (a popup, outside the desktop), then the permission for ~/Data8 (a dialog of
 * the desktop, or a popup). Returns the state it got to: 'workspace', 'signed-out' or 'needs-permission'.
 *
 * @param {import('./switch-drive.js').SwitchDrive} drive
 * @param {object} o
 * @param {object} o.puter                   puter.js
 * @param {string} o.folder                  "Data8"
 * @param {boolean} [o.interactive]          from a click: may open the sign-in popup and the permission prompt
 * @param {object} [o.hooks]                 beforeSwitch/afterSwitch, from the JupyterLab side (open documents)
 * @param {(m: string) => void} [o.progress]
 */
export async function connect(drive, { puter, folder, interactive = false, hooks = {}, progress = () => {} }) {
  let signedInNow = false;
  if (!puter.auth.isSignedIn()) {
    if (!interactive) return 'signed-out';
    if (puter.env === 'app') throw new Error('Open this course from Exosphere Workspace again to sign in');
    progress('Signing in…');
    await puter.auth.signIn().catch((e) => { throw safeError(e, 'Sign-in did not finish'); });
    if (!puter.auth.isSignedIn()) return 'signed-out';
    signedInNow = true;
  }
  const user = await puter.auth.getUser().catch((e) => { throw safeError(e, 'Could not read your account'); });
  const root = rootOf(user.username, folder);
  drive.setState({ user: user.username, root });
  let ok = await puter.fs.stat(root).then((i) => !!i?.is_dir, () => false);
  if (!ok) {
    // Web pages may open the permission popup only right after a click; signing in took that click.
    if (!interactive || (puter.env !== 'app' && signedInNow)) return 'needs-permission';
    progress(`Asking for access to ~/${cleanPath(folder)}…`);
    ok = await puter.ui.requestPermission({ permissions: [`fs:${root}:write`], create: 'dir' })
      .catch((e) => { throw safeError(e, 'The permission request failed'); });
    if (!ok) return 'needs-permission';
  }
  const workspace = new PuterDrive({ fs: puter.fs, root, serverSettings: drive.serverSettings, listTtlMs: 5_000 });
  await hooks.beforeSwitch?.();
  const { copied, large } = await copyCourse({ source: drive.browser, target: workspace, progress });
  watch(puter, workspace);
  drive.useWorkspace(workspace, user.username, large);
  if (copied) drive.setState({ note: `Copied ${copied} course files to ~/${cleanPath(folder)}` });
  await hooks.afterSwitch?.();
  return 'workspace';
}

/** Changes made elsewhere (another tab, the desktop, Python on another device) refresh the listings. */
export function watch(puter, workspace) {
  const on = puter.events?.onLocal;
  if (typeof on !== 'function') return false;
  try {
    on.call(puter.events, `fs:${workspace.root}`, ({ event } = {}) => {
      if (!event) return;
      if (event.op === 'gap' || !event.path) {
        workspace.invalidateAll();
        workspace.fileChanged.emit({ type: 'new', oldValue: null, newValue: { path: '', type: 'directory' } });
        return;
      }
      if (!event.path.startsWith(`${workspace.root}/`)) return;
      const rel = event.path.slice(workspace.root.length + 1);
      if (rel.startsWith('.')) return;
      workspace.invalidate(rel);
      if (event.op === 'remove') workspace.fileChanged.emit({ type: 'delete', oldValue: { path: rel }, newValue: null });
      else workspace.fileChanged.emit({ type: 'save', oldValue: null, newValue: { path: rel } });
    });
    return true;
  } catch {
    return false; // events switched off on this instance: listings refresh on their own after a few seconds
  }
}
