// Copies the course into the student's ~/Data8 the first time they sign in, and new course files later, without
// overwriting anything there. The source is the browser drive, which shows the course's files with any edits the
// student made in this browser before signing in, so that work comes along too.
//
// Files of COPY_LIMIT bytes or more stay on the course site, so the course takes little of a student's storage; the
// drive reads them from there (switch-drive.js).
//
// <root>/.course-files.json records every course path copied (or found already there), so a file the student
// deletes stays deleted, and a later build of the course adds only its new files.
import { COURSE_RECORD, bodyOf, baseOf, dirOf, join } from './puter-drive.js';

export const COPY_LIMIT = 1024 * 1024;

/** Every file under a drive's folder, as {path, size} (a Contents.IDrive's own listings). */
export async function walkDrive(drive, dir = '') {
  const model = await drive.get(dir, { content: true });
  const out = [];
  for (const item of model.content ?? []) {
    if (item.type === 'directory') out.push(...(await walkDrive(drive, item.path)));
    else out.push({ path: item.path, size: item.size ?? 0 });
  }
  return out;
}

async function readRecord(drive) {
  try {
    const m = await drive.get(COURSE_RECORD, { content: true, format: 'text' });
    const paths = JSON.parse(m.content)?.copied;
    return new Set(Array.isArray(paths) ? paths : []);
  } catch {
    return new Set();
  }
}

/**
 * @param {object} o
 * @param {object} o.source   the browser drive (BrowserStorageDrive)
 * @param {import('./puter-drive.js').PuterDrive} o.target
 * @param {(msg: string) => void} [o.progress]
 * @param {number} [o.limit]   files this size or larger stay on the course site
 * @returns {Promise<{copied: number, already: number, large: string[]}>}  large: the paths left on the course site
 */
export async function copyCourse({ source, target, progress = () => {}, limit = COPY_LIMIT }) {
  const files = await walkDrive(source);
  const large = files.filter((f) => f.size >= limit).map((f) => f.path);
  const course = files.filter((f) => f.size < limit).map((f) => f.path);
  const record = await readRecord(target);
  const fresh = course.filter((p) => !record.has(p));
  if (!fresh.length) return { copied: 0, already: course.length, large };
  // Only now look at what the student has (one listing per folder).
  const have = new Set((await walkDrive(target)).map((f) => f.path));
  const todo = fresh.filter((p) => !have.has(p));
  if (todo.length) {
    progress(`Copying ${todo.length} course files to your Workspace files…`);
    const uploads = [];
    for (const p of todo) {
      const model = await source.get(p, { content: true });
      const file = new File([bodyOf(model)], baseOf(p), { type: model.mimetype || 'application/octet-stream' });
      file.finalPath = p; // puter.fs.upload puts it at <root>/<finalPath>
      uploads.push(file);
    }
    if (typeof target.fs.upload === 'function') {
      // One request for the lot (fs:batch budget), parents created as needed; nothing overwritten.
      await target._call('copy the course', () =>
        target.fs.upload(uploads, target.root, { overwrite: false, dedupeName: false, createMissingParents: true }));
    } else {
      for (const f of uploads) {
        await target._call(`copy ${f.finalPath}`, () =>
          target.fs.write(join(target.root, f.finalPath), f, { overwrite: false, dedupeName: false, createMissingParents: true }));
      }
    }
    target.invalidateAll();
  }
  const copied = new Set([...record, ...course.filter((p) => todo.includes(p) || have.has(p))]);
  if (copied.size !== record.size) {
    await target._call('record the course files', () =>
      target.fs.write(join(target.root, COURSE_RECORD), JSON.stringify({ copied: [...copied].sort() }, null, 1),
        { overwrite: true, dedupeName: false, createMissingParents: true }));
  }
  for (const d of new Set(todo.map(dirOf))) target.invalidate(d);
  return { copied: todo.length, already: course.length - todo.length, large };
}
