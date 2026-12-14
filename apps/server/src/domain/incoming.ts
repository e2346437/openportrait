import crypto from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { tables } from "@openportrait/db";
import fs from "node:fs";
import path from "node:path";
import { DomainError, newId, type ServiceContext } from "./context.js";
import { incomingSubfolderHooks } from "../extension-hooks.js";
import { resolveInside, safeSegment } from "./folders.js";
import { addChild, ensureChildFolder, healChildFolders, folderSettings, getShoot, listChildren, listShoots } from "./shoots.js";
import { scanPhotos } from "./tether.js";
import { TRASH_DIR, TRASH_KEEP_MS, moveToTrash } from "../upload/files.js";
import { ymdIn } from "./time.js";

/** A file still arriving over SFTP keeps changing; leave it alone until it has been quiet this long. */
const QUIET_MS = 8_000;

export interface IncomingFile {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** False while the camera is still sending it. */
  ready: boolean;
}

export interface IncomingGroup {
  /** The folder under /incoming, such as "Z9/2026-11-14". Empty for files directly in /incoming. */
  key: string;
  label: string;
  /** The day these were shot, as year-month-day in the studio's time zone. */
  date: string;
  files: IncomingFile[];
  bytes: number;
  /** Shoots on that day that have a folder to move into. */
  suggestions: Array<{ id: string; subject: string }>;
}

/** Camera files waiting in Incoming, grouped by the folder the camera put them in (one per camera and day). */
export function listIncoming(ctx: ServiceContext, now = Date.now()): { groups: IncomingGroup[]; total: number; dir: string } {
  const tz = ctx.settings.get("studio.timezone") ?? "UTC";
  const found = scanPhotos(ctx.config.incomingDir);
  const byFolder = new Map<string, IncomingFile[]>();
  for (const f of found) {
    const slash = f.rel.lastIndexOf("/");
    const key = slash === -1 ? "" : f.rel.slice(0, slash);
    const list = byFolder.get(key) ?? [];
    list.push({ path: f.rel, name: f.rel.slice(slash + 1), size: f.size, mtimeMs: f.mtimeMs, ready: now - f.mtimeMs >= QUIET_MS });
    byFolder.set(key, list);
  }
  const shoots = listShoots(ctx, { status: "active", when: "all", limit: 200, children: "show" }).items.filter((s) => s.folderPath);
  const groups = [...byFolder.entries()].map(([key, files]) => {
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const named = key.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const date = named ?? ymdIn(Math.max(...files.map((f) => f.mtimeMs)), tz);
    return {
      key,
      label: key || "Loose files",
      date,
      files,
      bytes: files.reduce((n, f) => n + f.size, 0),
      suggestions: shoots.filter((s) => s.startsAt !== null && ymdIn(s.startsAt, tz) === date).map((s) => ({ id: s.id, subject: s.subject })),
    };
  });
  groups.sort((a, b) => b.date.localeCompare(a.date) || a.label.localeCompare(b.label));
  return { groups, total: found.length, dir: ctx.config.incomingDir };
}

const hashOf = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("data", (c) => h.update(c))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });

function freeName(dir: string, name: string): string {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
  throw new DomainError("invalid", "Too many files with that name.");
}

export interface MoveResult {
  moved: number;
  skipped: Array<{ path: string; reason: string }>;
  folder: string;
}

/**
 * Moves camera files into a shoot's RAW folder. Each is copied, checked against the original by checksum,
 * and only then removed from Incoming, so a failed or interrupted move never loses a photo.
 */
export async function moveToShoot(ctx: ServiceContext, shootId: string, paths: string[]): Promise<MoveResult> {
  const shoot = getShoot(ctx, shootId);
  if (!shoot.folderPath) throw new DomainError("invalid", "This shoot doesn't have a folder yet. Open the shoot and create its folder first.", 409);
  const rel = `${shoot.folderPath}/${folderSettings(ctx).rawSubdir}`;
  const dest = resolveInside(ctx.config.galleriesDir, rel);
  fs.mkdirSync(dest, { recursive: true });
  const result: MoveResult = { moved: 0, skipped: [], folder: rel };
  const skip = (p: string, reason: string) => result.skipped.push({ path: p, reason });

  for (const p of [...new Set(paths)]) {
    let src: string;
    try {
      src = resolveInside(ctx.config.incomingDir, p);
    } catch {
      skip(p, "Not inside Incoming.");
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(src);
    } catch {
      skip(p, "Already moved or removed.");
      continue;
    }
    if (!st.isFile()) {
      skip(p, "Not a file.");
      continue;
    }
    if (Date.now() - st.mtimeMs < QUIET_MS) {
      skip(p, "Still arriving from the camera.");
      continue;
    }
    let into = dest;
    for (const hook of incomingSubfolderHooks) {
      const sub = safeSegment(String(hook({ shootId, path: p }) ?? ""));
      if (sub) {
        into = path.join(dest, sub);
        break;
      }
    }
    const target = path.join(into, freeName(into, path.basename(src)));
    try {
      fs.mkdirSync(into, { recursive: true });
      fs.copyFileSync(src, target, fs.constants.COPYFILE_EXCL);
      if ((await hashOf(src)) !== (await hashOf(target))) {
        fs.rmSync(target, { force: true });
        skip(p, "The copy didn't match the original, so nothing was removed.");
        continue;
      }
      fs.unlinkSync(src);
      result.moved++;
      // Tidy up the camera's now-empty day folder, but never Incoming itself.
      for (let d = path.dirname(src); d !== path.resolve(ctx.config.incomingDir) && d.startsWith(path.resolve(ctx.config.incomingDir)); d = path.dirname(d)) {
        if (fs.readdirSync(d).length) break;
        fs.rmdirSync(d);
      }
    } catch (err) {
      fs.rmSync(target, { force: true });
      skip(p, `Couldn't copy it: ${(err as Error).message}`);
    }
  }
  return result;
}

export interface DeleteResult {
  deleted: number;
  bytes: number;
  skipped: Array<{ path: string; reason: string }>;
  /** Days the deleted photos stay recoverable in a hidden .deleted folder before they are removed for good. */
  keepDays: number;
}

/**
 * Deletes camera files from Incoming. Each file is moved into the hidden .deleted folder of its camera folder
 * (the same place photos deleted from a camera wait), and is removed for good after 7 days. A file that is still
 * arriving is never touched, so a delete can't race the camera.
 */
export function deleteIncoming(ctx: ServiceContext, paths: string[]): DeleteResult {
  const root = path.resolve(ctx.config.incomingDir);
  const result: DeleteResult = { deleted: 0, bytes: 0, skipped: [], keepDays: Math.round(TRASH_KEEP_MS / 86_400_000) };
  const skip = (p: string, reason: string) => result.skipped.push({ path: p, reason });
  for (const p of [...new Set(paths)]) {
    let src: string;
    try {
      src = resolveInside(ctx.config.incomingDir, p);
    } catch {
      skip(p, "Not inside Incoming.");
      continue;
    }
    if (src.split(path.sep).includes(TRASH_DIR)) {
      skip(p, "Not inside Incoming.");
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(src);
    } catch {
      skip(p, "Already moved or removed.");
      continue;
    }
    if (!st.isFile()) {
      skip(p, "Not a file.");
      continue;
    }
    if (Date.now() - st.mtimeMs < QUIET_MS) {
      skip(p, "Still arriving from the camera.");
      continue;
    }
    // Each camera folder keeps its own trash; files loose in Incoming use Incoming's.
    const parts = path.relative(root, src).split(path.sep);
    const trashRoot = parts.length > 1 ? path.join(root, parts[0]!) : root;
    try {
      moveToTrash(trashRoot, src);
      result.deleted++;
      result.bytes += st.size;
      for (let d = path.dirname(src); d !== root && d.startsWith(root); d = path.dirname(d)) {
        if (fs.readdirSync(d).length) break;
        fs.rmdirSync(d);
      }
    } catch (err) {
      skip(p, `Couldn't delete it: ${(err as Error).message}`);
    }
  }
  return result;
}

export interface NameCard {
  /** A person already on the day. Their existing shoot is used instead of making one. */
  childId?: string | null;
  /** The Incoming path of the frame showing the person's name (the whiteboard photo). */
  path: string;
  name: string;
  email?: string | null;
}

export interface SortResult {
  people: Array<{ shootId: string; subject: string; frames: number; created: boolean; matched: boolean }>;
  moved: number;
  skipped: MoveResult["skipped"];
  /** Frames taken before the first name card; they stay in Incoming. */
  leftOver: number;
}

/**
 * Splits a pile of frames from one group day into people. Frames are put in the order they were taken; each name card
 * starts a person, and every frame up to the next card belongs to them (the card itself is their first frame).
 * Nothing moves until the whole request checks out, so a typo doesn't leave a half-sorted day.
 */
export async function sortByNameCards(ctx: ServiceContext, parentId: string, input: { paths: string[]; cards: NameCard[] }): Promise<SortResult> {
  const parent = getShoot(ctx, parentId);
  healChildFolders(ctx, parentId);
  if (parent.kind !== "group_day") throw new DomainError("invalid", "Make this shoot a group day first.", 400);
  const paths = [...new Set(input.paths)];
  if (!input.cards.length) throw new DomainError("invalid", "Mark at least one name card.", 400);
  const stamped = paths.map((p) => {
    let st: fs.Stats;
    try {
      st = fs.statSync(resolveInside(ctx.config.incomingDir, p));
    } catch {
      throw new DomainError("invalid", `${p} is no longer in Incoming. Reload and try again.`, 409);
    }
    return { p, t: st.mtimeMs };
  });
  stamped.sort((a, b) => a.t - b.t || a.p.localeCompare(b.p, undefined, { numeric: true }));
  const order = stamped.map((s) => s.p);
  const seen = new Set<string>();
  for (const c of input.cards) {
    if (!order.includes(c.path)) throw new DomainError("invalid", "A name card isn't among the selected photos.", 400);
    if (seen.has(c.path)) throw new DomainError("invalid", "A photo can only start one person.", 400);
    seen.add(c.path);
    if (!c.name.trim()) throw new DomainError("invalid", "Every name card needs a name.", 400);
  }
  const byPath = new Map(input.cards.map((c) => [c.path, c]));
  const groups: Array<{ card: NameCard; files: string[] }> = [];
  let leftOver = 0;
  for (const p of order) {
    const card = byPath.get(p);
    if (card) groups.push({ card, files: [p] });
    else if (groups.length) groups[groups.length - 1]!.files.push(p);
    else leftOver++;
  }
  const result: SortResult = { people: [], moved: 0, skipped: [], leftOver };
  for (const g of groups) {
    let added: ReturnType<typeof addChild>;
    if (g.card.childId) {
      const child = listChildren(ctx, parentId).find((c) => c.id === g.card.childId);
      if (!child) throw new DomainError("invalid", `${g.card.name} isn't on this day any more.`, 409);
      added = { child, matched: true, duplicate: true, folderError: child.folderPath ? null : ensureChildFolder(ctx, child.id) };
    } else {
      // A name typed with no email is matched to someone already on the day, so a second card for the same person doesn't make a duplicate.
      const key = g.card.name.trim().toLowerCase();
      const same = g.card.email?.trim() ? [] : listChildren(ctx, parentId).filter((c) => c.subject.trim().toLowerCase() === key);
      if (same.length === 1) {
        const child = same[0]!;
        added = { child, matched: true, duplicate: true, folderError: child.folderPath ? null : ensureChildFolder(ctx, child.id) };
      } else added = addChild(ctx, parentId, { name: g.card.name, email: g.card.email });
    }
    if (added.folderError) throw new DomainError("folder", `${g.card.name}: ${added.folderError}`, 409);
    const moved = await moveToShoot(ctx, added.child.id, g.files);
    result.moved += moved.moved;
    result.skipped.push(...moved.skipped);
    result.people.push({ shootId: added.child.id, subject: added.child.subject, frames: moved.moved, created: !added.duplicate, matched: added.matched });
  }
  return result;
}

// ---- marks made while shooting (the live view), applied when the day is sorted ----

const { subjectMark } = tables;

export function listMarks(ctx: ServiceContext, parentId: string) {
  getShoot(ctx, parentId);
  return ctx.db.select().from(subjectMark).where(eq(subjectMark.parentId, parentId)).orderBy(asc(subjectMark.createdAt)).all();
}

export function addMark(ctx: ServiceContext, parentId: string, input: { path: string; name: string; email?: string | null; childId?: string | null }) {
  const parent = getShoot(ctx, parentId);
  if (parent.kind !== "group_day") throw new DomainError("invalid", "Make this shoot a group day first.", 400);
  const name = input.name.trim();
  if (!name) throw new DomainError("invalid", "Add a name.", 400);
  try {
    statSafe(ctx, input.path);
  } catch {
    throw new DomainError("invalid", "That photo is no longer in Incoming.", 409);
  }
  if (input.childId && !listChildren(ctx, parentId).some((c) => c.id === input.childId)) throw new DomainError("invalid", "That person isn't on this day.", 400);
  const values = { id: newId(), parentId, path: input.path, name, email: input.email?.trim().toLowerCase() || null, childId: input.childId ?? null };
  ctx.db
    .insert(subjectMark)
    .values(values)
    .onConflictDoUpdate({ target: [subjectMark.parentId, subjectMark.path], set: { name: values.name, email: values.email, childId: values.childId } })
    .run();
  return listMarks(ctx, parentId);
}

export function removeMark(ctx: ServiceContext, parentId: string, markPath: string) {
  ctx.db.delete(subjectMark).where(and(eq(subjectMark.parentId, parentId), eq(subjectMark.path, markPath))).run();
  return listMarks(ctx, parentId);
}

function statSafe(ctx: ServiceContext, rel: string) {
  return fs.statSync(resolveInside(ctx.config.incomingDir, rel));
}

/** Sorts the frames around the saved marks: every ready frame in the camera folders the marks came from. Clears the marks it used. */
export async function applyMarks(ctx: ServiceContext, parentId: string): Promise<SortResult> {
  const marks = listMarks(ctx, parentId).filter((m) => {
    try {
      statSafe(ctx, m.path);
      return true;
    } catch {
      return false; // the frame was moved or deleted since
    }
  });
  if (!marks.length) throw new DomainError("invalid", "No name cards are marked yet.", 400);
  const folders = new Set(marks.map((m) => (m.path.includes("/") ? m.path.slice(0, m.path.lastIndexOf("/")) : "")));
  const now = Date.now();
  const paths = scanPhotos(ctx.config.incomingDir)
    .filter((f) => folders.has(f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : "") && now - f.mtimeMs >= QUIET_MS)
    .map((f) => f.rel);
  const result = await sortByNameCards(ctx, parentId, { paths, cards: marks.map((m) => ({ path: m.path, name: m.name, email: m.email, childId: m.childId })) });
  ctx.db.delete(subjectMark).where(eq(subjectMark.parentId, parentId)).run();
  return result;
}
