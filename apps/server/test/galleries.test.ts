import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "@openportrait/config";
import { buildApp } from "../src/app.js";
import { discover, listGalleryFiles } from "../src/galleries/discover.js";
import { setTransportFactory } from "../src/domain/email.js";
import { splitParts } from "../src/galleries/zip.js";
import { isImageFile, resolveInside, titleFromFolder } from "../src/galleries/files.js";

let app: FastifyInstance;
let root: string;
let share: string;
let staff: string;

async function jpeg(file: string, color: { r: number; g: number; b: number }, width = 300, height = 200) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width, height, channels: 3, background: color } }).jpeg().toFile(file);
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(file, past, past);
}

const red = { r: 200, g: 30, b: 30 };
const blue = { r: 30, g: 30, b: 200 };
const green = { r: 30, g: 160, b: 60 };

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "op-gal-"));
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web"), INGEST_SETTLE_SECONDS: "0" });
  share = config.galleriesDir;
  fs.mkdirSync(share, { recursive: true });
  app = await buildApp({ config, startBackground: false, setupCode: null, logger: false });
  const res = await app.inject({ method: "POST", url: "/api/studio/setup", payload: { studioName: "Test Studio", ownerName: "Pat", email: "pat@example.com", password: "correct horse battery", timezone: "UTC" } });
  staff = `op_session=${res.cookies.find((c) => c.name === "op_session")!.value}`;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const studio = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url: `/api/studio${url}`, payload, headers: { cookie: staff } });

/** Scans, turns the first inbox folder into a gallery, builds previews. */
async function galleryFromShare(): Promise<{ id: string; slug: string; detail: any }> {
  await studio("POST", "/ingest/rescan");
  const folders = (await studio("GET", "/ingest/folders")).json().folders;
  const created = (await studio("POST", `/ingest/folders/${folders[0].id}/gallery`, {})).json();
  await app.ctx.jobs.drain();
  const detail = (await studio("GET", `/galleries/${created.galleryId}`)).json();
  return { id: created.galleryId, slug: detail.gallery.slug, detail };
}

describe("shoots", () => {
  it("turns a shoot's delivery folder into its gallery, and shares it when the shoot type auto-publishes", async () => {
    const type = (await studio("GET", "/shoot-types")).json().types[0];
    await studio("PATCH", `/shoot-types/${type.id}`, { autoPublish: true });
    const contact = (await studio("POST", "/contacts", { firstName: "Dana", lastName: "Lee", email: "dana@example.com" })).json();
    const created = (await studio("POST", "/shoots", { primaryContactId: contact.contact?.id ?? contact.id, shootTypeId: type.id, subject: "Dana & Sam", events: [{ startsAt: Date.UTC(2026, 10, 14, 15), endsAt: Date.UTC(2026, 10, 14, 17) }] })).json();
    const folder = created.shoot.folder.path as string;
    await jpeg(path.join(share, folder, "Gallery/a.jpg"), red);

    await studio("POST", "/ingest/rescan");
    await app.ctx.jobs.drain();
    const list = (await studio("GET", "/galleries")).json().galleries;
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("Dana & Sam");
    expect(list[0].status).toBe("live");
    expect((await studio("GET", "/ingest/folders")).json().folders).toHaveLength(0);
  });
});

describe("media URLs (SEC-004)", () => {
  it("expire, are bound to their expiry, and stop working when the gallery is unpublished or the photo hidden", async () => {
    await jpeg(path.join(share, "Kim Family/a.jpg"), red);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    const visitor = (await app.inject({ method: "GET", url: `/api/g/${slug}` })).json();
    const url: string = visitor.photos[0].thumb;
    const get = (u: string) => app.inject({ method: "GET", url: u });
    expect((await get(url)).statusCode).toBe(200);
    // A signature for one expiry doesn't work with another, and a URL without an expiry is refused.
    expect((await get(url.replace(/e=\d+/, "e=99999999999"))).statusCode).toBe(404);
    expect((await get(url.replace(/e=\d+&/, ""))).statusCode).toBe(404);
    // After the window has passed, the same URL is dead.
    const real = Date.now;
    Date.now = () => real() + 13 * 3600_000;
    try {
      expect((await get(url)).statusCode).toBe(404);
    } finally {
      Date.now = real;
    }
    // Unpublishing kills URLs that were already handed out.
    await studio("POST", `/galleries/${id}/unpublish`);
    expect((await get(url)).statusCode).toBe(404);
    expect(detail.photos).toHaveLength(1);
  });
});

describe("access", () => {
  it("hides everything behind a password and then behind registration, and remembers both", async () => {
    await jpeg(path.join(share, "Kim Family/a.jpg"), red);
    const { id, slug } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    expect((await studio("PATCH", `/galleries/${id}`, { accessMode: "password" })).statusCode).toBe(400);
    const set = await studio("PATCH", `/galleries/${id}`, { accessMode: "password", password: "open sesame", registration: "email_name", welcomeMessage: "Hi Kims!" });
    expect(set.json().gallery).toMatchObject({ accessMode: "password", hasPassword: true, registration: "email_name" });
    expect(JSON.stringify(set.json().gallery)).not.toContain("open sesame");

    const get = (cookie = "") => app.inject({ method: "GET", url: `/api/g/${slug}`, headers: cookie ? { cookie } : {} });
    let r = (await get()).json();
    expect(r.gate).toEqual({ password: true, register: "email_name" });
    expect(r.photos).toEqual([]);
    expect(r.gallery.cover).toBeNull();

    const wrong = await app.inject({ method: "POST", url: `/api/g/${slug}/unlock`, payload: { password: "nope" } });
    expect(wrong.statusCode).toBe(401);
    const right = await app.inject({ method: "POST", url: `/api/g/${slug}/unlock`, payload: { password: "open sesame" } });
    expect(right.statusCode).toBe(200);
    const pass = right.cookies.map((c) => `${c.name}=${c.value}`).join("; ");

    r = (await get(pass)).json();
    expect(r.gate).toEqual({ password: false, register: "email_name" });

    const noName = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "kim@example.com" } });
    expect(noName.statusCode).toBe(400);
    const reg = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "kim@example.com", name: "Kim Lee" } });
    const both = `${pass}; ${reg.cookies.map((c) => `${c.name}=${c.value}`).join("; ")}`;
    r = (await get(both)).json();
    expect(r.gate).toBeUndefined();
    expect(r.photos).toHaveLength(1);
    expect(r.gallery.welcomeMessage).toBe("Hi Kims!");

    // A new password locks out everyone who knew the old one.
    await studio("PATCH", `/galleries/${id}`, { password: "different one" });
    expect((await get(both)).json().gate).toEqual({ password: true, register: null });
    // Staff previewing are never gated.
    expect((await app.inject({ method: "GET", url: `/api/g/${slug}`, headers: { cookie: staff } })).json().photos).toHaveLength(1);
  });

  it("trims transparent margins from an uploaded logo and fits it in 600 x 300", async () => {
    const mark = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const padded = await sharp({ create: { width: 1000, height: 1000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: mark, left: 300, top: 450 }])
      .png()
      .toBuffer();
    const put = await app.inject({ method: "PUT", url: "/api/studio/branding/logo", payload: padded, headers: { cookie: staff, "content-type": "image/png" } });
    expect(put.statusCode).toBe(200);
    const meta = await sharp((await app.inject({ method: "GET", url: put.json().logo })).rawPayload).metadata();
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(100);
  });

  it("stores a studio logo as a small PNG and serves it publicly", async () => {
    const png = await sharp({ create: { width: 1200, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
    const put = await app.inject({ method: "PUT", url: "/api/studio/branding/logo", payload: png, headers: { cookie: staff, "content-type": "image/png" } });
    expect(put.statusCode).toBe(200);
    const got = await app.inject({ method: "GET", url: put.json().logo });
    expect(got.statusCode).toBe(200);
    expect((await sharp(got.rawPayload).metadata()).width).toBe(600);
    expect((await app.inject({ method: "DELETE", url: "/api/studio/branding/logo", headers: { cookie: staff } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/branding/logo" })).statusCode).toBe(404);
  });
});

describe("resumable uploads", () => {
  it("resumes where it stopped, lands the file in a set, and never overwrites", async () => {
    await jpeg(path.join(share, "Park Family/one.jpg"), red);
    const { id, detail } = await galleryFromShare();
    const bytes = await sharp({ create: { width: 800, height: 600, channels: 3, background: blue } }).jpeg({ quality: 95 }).toBuffer();
    const third = Math.ceil(bytes.length / 3);
    const modified = Date.now() - 120_000;
    const start = () => studio("POST", "/uploads", { galleryId: id, set: "Extras", filename: "one.jpg", size: bytes.length, lastModified: modified });
    const send = (uploadId: string, offset: number, chunk: Buffer) =>
      app.inject({ method: "PATCH", url: `/api/studio/uploads/${uploadId}`, payload: chunk, headers: { cookie: staff, "content-type": "application/offset+octet-stream", "upload-offset": String(offset) } });

    expect((await studio("POST", "/uploads", { galleryId: id, filename: "notes.txt", size: 10 })).statusCode).toBe(415);
    // Names a browser sends for real photos must start an upload: case, .jpeg, underscore-leading, and any/no MIME (the server only reads the filename).
    for (const filename of ["_DSC5098.jpg", "IMG_1.JPG", "IMG_2.jpeg", "IMG_3.JpG"]) {
      const r = await studio("POST", "/uploads", { galleryId: id, set: "Extras", filename, size: 10, lastModified: modified });
      expect(r.statusCode, filename).toBe(200);
    }

    const first = (await start()).json();
    expect(first.offset).toBe(0);
    expect((await send(first.id, 0, bytes.subarray(0, third))).json()).toMatchObject({ offset: third, done: false });
    // The tab closes. Picking the same file again continues from where it stopped.
    const again = (await start()).json();
    expect(again).toMatchObject({ id: first.id, offset: third });
    expect((await send(first.id, 0, bytes.subarray(0, third))).statusCode).toBe(409);
    expect((await send(first.id, third, bytes.subarray(third, third * 2))).json().done).toBe(false);
    const done = (await send(first.id, third * 2, bytes.subarray(third * 2))).json();
    expect(done).toMatchObject({ done: true, filename: "one.jpg" });
    expect(fs.readFileSync(path.join(share, "Park Family/Extras/one.jpg"))).toEqual(bytes);

    // Same name again lands beside it, not over it.
    const second = (await start()).json();
    await send(second.id, 0, bytes);
    expect(fs.existsSync(path.join(share, "Park Family/Extras/one (2).jpg"))).toBe(true);

    await app.ctx.galleries.syncGallery(id);
    await app.ctx.jobs.drain();
    const photos = (await studio("GET", `/galleries/${id}`)).json().photos;
    expect(photos.map((p: { filename: string }) => p.filename).sort()).toEqual(["one (2).jpg", "one.jpg", "one.jpg"]);
    expect(detail.photos).toHaveLength(1);
  });
});

describe("zip downloads", () => {
  const names = (buf: Buffer) => [...buf.toString("latin1").matchAll(/PK\x03\x04[\s\S]{26}([^\x00-\x1f]{3,80}?\.jpg)/g)].map((m) => m[1]);

  it("zips what the lock allows, keeps sets as folders, and refuses what is locked", async () => {
    const shoot = path.join(share, "Ito Family");
    await jpeg(path.join(shoot, "Highlights/h1.jpg"), red);
    await jpeg(path.join(shoot, "Highlights/h2.jpg"), blue);
    await jpeg(path.join(shoot, "Full/f1.jpg"), green);
    const { id, slug } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "highlights_early" });
    const sets = (await studio("GET", `/galleries/${id}`)).json().sets;
    await studio("PATCH", `/galleries/${id}/sets/${sets.find((s: { name: string }) => s.name === "Highlights").id}`, { earlyDownload: true });

    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "ito@example.com" } });
    const cookie = who.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie } });

    // Locked: only Highlights is on offer, and "Everything" holds just those two photos.
    const opts = (await get(`/api/g/${slug}/downloads`)).json().downloads;
    expect(opts.find((d: { key: string }) => d.key === "gallery")).toMatchObject({ count: 2, parts: 1 });
    expect(opts.some((d: { name: string }) => d.name === "Full")).toBe(false);
    const all = await get(`/api/g/${slug}/zip?scope=gallery`);
    expect(all.statusCode).toBe(200);
    expect(all.headers["content-type"]).toBe("application/zip");
    expect(all.headers["content-disposition"]).toContain(".zip");
    expect(all.rawPayload.subarray(0, 2).toString()).toBe("PK");
    expect(names(all.rawPayload).sort()).toEqual(["Highlights/h1.jpg", "Highlights/h2.jpg"]);
    const full = (await studio("GET", `/galleries/${id}`)).json().sets.find((s: { name: string }) => s.name === "Full");
    expect((await get(`/api/g/${slug}/zip?scope=set&set=${full.id}`)).statusCode).toBe(404);

    // Paid: everything opens, and a visitor must be identified.
    await studio("POST", `/galleries/${id}/unlock`, { locked: false });
    expect(names((await get(`/api/g/${slug}/zip?scope=gallery`)).rawPayload).sort()).toEqual(["Full/f1.jpg", "Highlights/h1.jpg", "Highlights/h2.jpg"]);
    expect((await app.inject({ method: "GET", url: `/api/g/${slug}/zip?scope=gallery` })).statusCode).toBe(401);
    const events = (await studio("GET", `/galleries/${id}`)).json().gallery.downloads;
    expect(events).toBeGreaterThanOrEqual(2);
  });

  it("splits big galleries into parts under the limit", () => {
    const e = (bytes: number) => ({ photo: {} as never, name: "x", bytes });
    const parts = splitParts([e(900), e(900), e(900), e(5000), e(100)], 2000);
    expect(parts.map((p) => p.map((x) => x.bytes))).toEqual([[900, 900], [900], [5000], [100]]);
    expect(splitParts([], 2000)).toEqual([]);
  });
});

describe("single photo download names", () => {
  it("adds the set name only when two sets hold files with the same name", async () => {
    await jpeg(path.join(share, "Jake/Gallery/4x5 Crop/Shot-01.jpg"), red);
    await jpeg(path.join(share, "Jake/Gallery/Square Crop/Shot-01.jpg"), blue);
    await jpeg(path.join(share, "Jake/Gallery/Square Crop/Only-02.jpg"), green);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "ana@example.com" } });
    const cookie = `op_client=${who.cookies.find((c) => c.name === "op_client")!.value}`;
    const nameOf = async (photoId: string) => decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec((await app.inject({ url: `/api/g/${slug}/photos/${photoId}/download`, headers: { cookie } })).headers["content-disposition"] as string)![1]);
    const names = [];
    for (const ph of detail.photos) names.push(await nameOf(ph.id));
    expect(names.sort()).toEqual(["4x5 Crop - Shot-01.jpg", "Only-02.jpg", "Square Crop - Shot-01.jpg"]);
  });
});

describe("download limits", () => {
  it("caps downloads and files per client, counts each client separately, and never limits staff", async () => {
    await jpeg(path.join(share, "Lim/Gallery/a.jpg"), red);
    await jpeg(path.join(share, "Lim/Gallery/b.jpg"), blue);
    await jpeg(path.join(share, "Lim/Gallery/c.jpg"), green);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    expect((await studio("PATCH", `/galleries/${id}`, { downloadMaxTimes: 0 })).statusCode).toBe(400);
    const saved = (await studio("PATCH", `/galleries/${id}`, { downloadMaxTimes: 3, downloadMaxFiles: 4 })).json().gallery;
    expect(saved).toMatchObject({ downloadMaxTimes: 3, downloadMaxFiles: 4 });

    const client = async (email: string) => {
      const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email } });
      return `op_client=${who.cookies.find((c) => c.name === "op_client")!.value}`;
    };
    const ana = await client("ana@example.com");
    const ben = await client("ben@example.com");
    const photo = (name: string) => detail.photos.find((x: { filename: string }) => x.filename === name).id;
    const one = (cookie: string, name: string) => app.inject({ url: `/api/g/${slug}/photos/${photo(name)}/download`, headers: { cookie } });

    // A 3-file zip is fine (3 of 4 files, 1 of 3 downloads); a second would exceed the file cap.
    const zip1 = await app.inject({ url: `/api/g/${slug}/zip?scope=gallery`, headers: { cookie: ana } });
    expect(zip1.statusCode).toBe(200);
    const opts = (await app.inject({ url: `/api/g/${slug}/downloads`, headers: { cookie: ana } })).json();
    expect(opts.allowance).toMatchObject({ usedTimes: 1, usedFiles: 3, timesLeft: 2, filesLeft: 1 });
    expect(opts.downloads.find((d: { key: string }) => d.key === "gallery").blocked).toMatch(/1 file left/);
    const tooMany = await app.inject({ url: `/api/g/${slug}/zip?scope=gallery`, headers: { cookie: ana } });
    expect(tooMany.statusCode).toBe(403);
    expect(tooMany.json().error).toBe("limit");

    // One more photo uses the last file; then the cap is reached.
    expect((await one(ana, "a.jpg")).statusCode).toBe(200);
    const done = await one(ana, "b.jpg");
    expect(done.statusCode).toBe(403);
    expect(done.json().message).toMatch(/4 files/);
    expect((await app.inject({ url: `/api/g/${slug}/allowance`, headers: { cookie: ana } })).json().blocked).toMatch(/4 files/);

    // Ben has his own allowance, and the times cap stops him after 3 single downloads.
    for (const n of ["a.jpg", "b.jpg", "c.jpg"]) expect((await one(ben, n)).statusCode).toBe(200);
    const last = await one(ben, "a.jpg");
    expect(last.statusCode).toBe(403);
    expect(last.json().message).toMatch(/all 3 of your downloads/);

    // Staff preview is never counted or blocked.
    const asStaff = await app.inject({ method: "GET", url: `/api/g/${slug}/photos/${photo("a.jpg")}/download`, headers: { cookie: `${staff}; ${ben}` } });
    expect(asStaff.statusCode).toBe(200);

    // No caps again: everything opens.
    await studio("PATCH", `/galleries/${id}`, { downloadMaxTimes: null, downloadMaxFiles: null });
    expect((await one(ben, "a.jpg")).statusCode).toBe(200);
  });
});

describe("watermark", () => {
  it("marks previews only while downloads wait for payment, and never the downloads", async () => {
    const shoot = path.join(share, "Oda Family");
    await jpeg(path.join(shoot, "Highlights/h1.jpg"), red, 900, 600);
    await jpeg(path.join(shoot, "Full/f1.jpg"), red, 900, 600);
    const { id, slug } = await galleryFromShare();
    const sets = (await studio("GET", `/galleries/${id}`)).json().sets;
    await studio("PATCH", `/galleries/${id}/sets/${sets.find((s: { name: string }) => s.name === "Highlights").id}`, { earlyDownload: true });
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "oda@example.com" } });
    const cookie = who.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const photos = async () => (await app.inject({ method: "GET", url: `/api/g/${slug}`, headers: { cookie } })).json().photos as Array<{ filename: string; thumb: string; preview: string }>;
    const find = (list: Array<{ filename: string }>, name: string) => list.find((p) => p.filename === name) as { thumb: string; preview: string };

    // No lock: nothing is marked.
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    expect(find(await photos(), "f1.jpg").preview).not.toContain("-pf-");

    // Locked until paid: marked. Highlights early: only the early set is clean.
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "highlights_early" });
    let list = await photos();
    expect(find(list, "f1.jpg").preview).toContain("preview-pf-");
    expect(find(list, "h1.jpg").preview).not.toContain("-pf-");
    const clean = await app.inject(find(list, "h1.jpg").preview);
    const marked = await app.inject(find(list, "f1.jpg").preview);
    expect(marked.statusCode).toBe(200);
    expect(marked.headers["content-type"]).toBe("image/webp");
    expect(marked.rawPayload.equals(clean.rawPayload)).toBe(false);
    // The watermark really is in the pixels: the marked version differs from the same photo unmarked.
    const unmarkedSame = await app.inject(find(await photos(), "f1.jpg").preview.replace("-pf-", "-x-"));
    expect(unmarkedSame.statusCode).toBe(404); // a variant you can't sign is refused
    const a = await sharp(clean.rawPayload).raw().toBuffer();
    const b = await sharp(marked.rawPayload).raw().toBuffer();
    expect(a.length).toBe(b.length);
    expect(a.equals(b)).toBe(false);

    // The wording is the studio's choice, and changing it gives new URLs.
    const before = find(list, "f1.jpg").preview;
    await studio("PUT", "/ingest/settings", { deliveryFolder: "Gallery", privateFolders: ["Originals"], defaultDownloadLock: "none", watermarkText: "ODA STUDIO" });
    expect(find(await photos(), "f1.jpg").preview).not.toBe(before);

    // Paid: previews are clean again, and the downloaded file was never marked.
    await studio("POST", `/galleries/${id}/unlock`, { locked: false });
    list = await photos();
    expect(find(list, "f1.jpg").preview).not.toContain("-pf-");
    const photo = (await studio("GET", `/galleries/${id}`)).json().photos.find((p: { filename: string }) => p.filename === "f1.jpg");
    const dl = await app.inject({ method: "GET", url: `/api/g/${slug}/photos/${photo.id}/download`, headers: { cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(fs.readFileSync(path.join(shoot, "Full/f1.jpg")))).toBe(true);
  });
});

describe("folder discovery", () => {
  it("treats a folder with a Gallery subfolder as a shoot and never reads Originals", async () => {
    const shoot = path.join(share, "2026/2026-11-14 Family - Smith Family");
    await jpeg(path.join(shoot, "Gallery/Highlights/a.jpg"), red);
    await jpeg(path.join(shoot, "Gallery/Full Gallery/b.jpg"), blue);
    await jpeg(path.join(shoot, "Originals/RAW/raw-preview.jpg"), green);
    expect(discover(share)).toEqual([{ shootFolder: "2026/2026-11-14 Family - Smith Family", root: "2026/2026-11-14 Family - Smith Family/Gallery" }]);
    const sets = listGalleryFiles(share, "2026/2026-11-14 Family - Smith Family/Gallery");
    expect([...sets.keys()].sort()).toEqual(["Full Gallery", "Highlights"]);
  });

  it("groups image subfolders of a hand-made folder into one gallery, but not year folders", async () => {
    await jpeg(path.join(share, "Jones Wedding/Ceremony/1.jpg"), red);
    await jpeg(path.join(share, "Jones Wedding/Reception/2.jpg"), blue);
    await jpeg(path.join(share, "2025/Headshots Lee/1.jpg"), green);
    await jpeg(path.join(share, "2025/Headshots Kim/1.jpg"), green);
    await jpeg(path.join(share, ".openportrait/uploads/x.jpg"), green);
    expect(discover(share).map((c) => c.shootFolder)).toEqual(["2025/Headshots Kim", "2025/Headshots Lee", "Jones Wedding"]);
  });

  it("ignores partial and system files, and refuses paths outside the share", () => {
    expect(isImageFile("IMG_1.JPG")).toBe(true);
    expect(isImageFile("IMG_1.jpg.part")).toBe(false);
    expect(isImageFile("._IMG_1.jpg")).toBe(false);
    expect(isImageFile("IMG_1.NEF")).toBe(false);
    // Camera names, any extension case, and underscore-leading files (Nikon Adobe RGB) are photos.
    for (const n of ["_DSC5098.jpg", "_DSC5098.JPG", "_DSC5098.jpeg", "DSC_1.Jpeg", "photo.jpg"]) expect(isImageFile(n), n).toBe(true);
    expect(isImageFile(".hidden.jpg")).toBe(false);
    expect(isImageFile("Thumbs.db")).toBe(false);
    expect(() => resolveInside(share, "../etc/passwd")).toThrow();
    expect(titleFromFolder("2026-11-14 Family - Smith Family")).toBe("Smith Family");
    expect(titleFromFolder("Jones Wedding")).toBe("Jones Wedding");
  });
});

describe("ingest", () => {
  it("puts new folders in the inbox and imports them as a draft gallery with previews", async () => {
    await jpeg(path.join(share, "2026/2026-11-14 Family - Smith Family/Gallery/Highlights/a.jpg"), red, 400, 300);
    await jpeg(path.join(share, "2026/2026-11-14 Family - Smith Family/Gallery/b.jpg"), blue);
    await studio("POST", "/ingest/rescan");
    const { folders } = (await studio("GET", "/ingest/folders")).json();
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({ relPath: "2026/2026-11-14 Family - Smith Family", suggestedTitle: "Smith Family", fileCount: 2 });

    const { id, detail } = await galleryFromShare();
    expect(detail.gallery).toMatchObject({ title: "Smith Family", status: "draft" });
    expect(detail.sets.map((s: { name: string }) => s.name)).toEqual(["Photos", "Highlights"]);
    const a = detail.photos.find((p: { filename: string }) => p.filename === "a.jpg");
    expect(a).toMatchObject({ state: "ready", width: 400, height: 300 });
    expect(a.placeholder).toMatch(/^data:image\/webp;base64,/);
    expect(detail.gallery.coverPhotoId).toBeTruthy();
    expect(detail.lists).toEqual([expect.objectContaining({ name: "Favorites" })]);

    // Staff (who see drafts) can load thumbnails; the URL is signed with an expiry.
    const media = await app.inject({ method: "GET", url: a.thumb, headers: { cookie: staff } });
    expect(media.statusCode).toBe(200);
    expect(media.headers["content-type"]).toBe("image/webp");
    expect(media.headers["cache-control"]).toMatch(/^private, max-age=\d+$/);
    expect(a.thumb).toMatch(/\?e=\d+&s=/);
    expect((await app.inject({ method: "GET", url: a.thumb.replace(/s=.*/, "s=forged"), headers: { cookie: staff } })).statusCode).toBe(404);
    expect((await studio("GET", "/ingest/folders")).json().folders).toHaveLength(0);
    expect((await studio("GET", "/galleries")).json().galleries[0]).toMatchObject({ id, photoCount: 2, processing: 0 });
  });

  it("keeps a photo's identity across re-exports and renames, and marks deleted ones missing", async () => {
    const dir = path.join(share, "Lee Headshots");
    await jpeg(path.join(dir, "one.jpg"), red);
    await jpeg(path.join(dir, "two.jpg"), blue);
    const { id, detail } = await galleryFromShare();
    const one = detail.photos.find((p: { filename: string }) => p.filename === "one.jpg");

    // Re-export: same name, new pixels → same photo, new version.
    await jpeg(path.join(dir, "one.jpg"), green);
    fs.utimesSync(path.join(dir, "one.jpg"), new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));
    await app.ctx.galleries.scan();
    await app.ctx.jobs.drain();
    let photos = (await studio("GET", `/galleries/${id}`)).json().photos;
    const reexported = photos.find((p: { id: string }) => p.id === one.id);
    expect(reexported.filename).toBe("one.jpg");
    expect(reexported.thumb).not.toBe(one.thumb);

    // Rename: same pixels, new name → same photo.
    fs.renameSync(path.join(dir, "two.jpg"), path.join(dir, "two-renamed.jpg"));
    const two = photos.find((p: { filename: string }) => p.filename === "two.jpg");
    await app.ctx.galleries.scan();
    photos = (await studio("GET", `/galleries/${id}`)).json().photos;
    expect(photos.find((p: { id: string }) => p.id === two.id).filename).toBe("two-renamed.jpg");

    // Delete: kept as missing so favorites survive a re-export that briefly removes files.
    fs.rmSync(path.join(dir, "one.jpg"));
    await app.ctx.galleries.scan();
    photos = (await studio("GET", `/galleries/${id}`)).json().photos;
    expect(photos.find((p: { id: string }) => p.id === one.id).state).toBe("missing");
  });

  it("waits for files that are still being written", async () => {
    const file = path.join(share, "Busy/a.jpg");
    await jpeg(file, red);
    const { id } = await galleryFromShare();
    await sharp({ create: { width: 10, height: 10, channels: 3, background: blue } }).jpeg().toFile(path.join(share, "Busy/b.jpg"));
    const ingest = new (app.ctx.galleries.constructor as typeof import("../src/galleries/ingest.js").GalleryIngest)({
      db: app.ctx.db,
      settings: app.ctx.settings,
      galleriesDir: share,
      settleSeconds: 30,
      logger: app.log,
    });
    const r = await ingest.scan();
    ingest.close();
    expect(r.waiting).toBe(1);
    expect((await studio("GET", `/galleries/${id}`)).json().photos).toHaveLength(1);
  });
});

describe("client gallery", () => {
  it("is hidden until published, then shows sets and photos", async () => {
    await jpeg(path.join(share, "Kim/Gallery/Highlights/a.jpg"), red);
    await jpeg(path.join(share, "Kim/Gallery/Full/b.jpg"), blue);
    const { id, slug } = await galleryFromShare();
    expect((await app.inject(`/api/g/${slug}`)).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/g/${slug}`, headers: { cookie: staff } })).json().gallery.preview).toBe(true);

    expect((await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" })).statusCode).toBe(200);
    const page = (await app.inject(`/api/g/${slug}`)).json();
    expect(page.gallery).toMatchObject({ title: "Kim", preview: false });
    expect(page.sets.map((s: { name: string }) => s.name).sort()).toEqual(["Full", "Highlights"]);
    expect(page.photos).toHaveLength(2);
    expect(page.me).toEqual({ email: null, selections: [] });
    expect(page.studio.name).toBe("Test Studio");
  });

  it("asks for an email at the first favorite, enforces list caps, and locks a list once sent", async () => {
    await jpeg(path.join(share, "Ng/a.jpg"), red);
    await jpeg(path.join(share, "Ng/b.jpg"), blue);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    const listId = detail.lists[0].id;
    await studio("PATCH", `/galleries/${id}/lists/${listId}`, { maxCount: 1 });
    const [a, b] = detail.photos.map((p: { id: string }) => p.id);

    expect((await app.inject({ method: "PUT", url: `/api/g/${slug}/lists/${listId}/photos/${a}` })).statusCode).toBe(401);
    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "Client@Example.com" } });
    const cookie = `op_client=${who.cookies.find((c) => c.name === "op_client")!.value}`;
    const fav = (photoId: string, method: "PUT" | "DELETE" = "PUT") => app.inject({ method, url: `/api/g/${slug}/lists/${listId}/photos/${photoId}`, headers: { cookie }, payload: {} });

    expect((await fav(a)).json().me.selections[0]).toMatchObject({ photoIds: [a], submittedAt: null });
    expect((await fav(b)).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/g/${slug}/lists/${listId}/submit`, headers: { cookie } })).statusCode).toBe(200);
    expect((await fav(a, "DELETE")).json().error).toBe("submitted");

    const { selections } = (await studio("GET", `/galleries/${id}/favorites`)).json();
    expect(selections[0]).toMatchObject({ clientEmail: "client@example.com", listName: "Favorites", items: [{ photoId: a, filename: "a.jpg" }] });
    expect(selections[0].submittedAt).toBeTypeOf("number");

    // A forged cookie is not an identity.
    expect((await app.inject({ method: "PUT", url: `/api/g/${slug}/lists/${listId}/photos/${b}`, headers: { cookie: "op_client=Y2xpZW50QGV4YW1wbGUuY29t.forged" } })).statusCode).toBe(401);
  });

  it("follows the download lock chosen at publish", async () => {
    await jpeg(path.join(share, "Diaz/Gallery/Highlights/a.jpg"), red);
    await jpeg(path.join(share, "Diaz/Gallery/Full/b.jpg"), blue);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "highlights_early" });
    const highlights = detail.sets.find((s: { name: string }) => s.name === "Highlights");
    await studio("PATCH", `/galleries/${id}/sets/${highlights.id}`, { earlyDownload: true });
    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "c@example.com" } });
    const cookie = `op_client=${who.cookies.find((c) => c.name === "op_client")!.value}`;
    const dl = (filename: string) => {
      const p = detail.photos.find((x: { filename: string }) => x.filename === filename);
      return app.inject({ url: `/api/g/${slug}/photos/${p.id}/download`, headers: { cookie } });
    };

    const early = await dl("a.jpg");
    expect(early.statusCode).toBe(200);
    expect(early.headers["content-disposition"]).toContain('filename="a.jpg"');
    expect((await dl("b.jpg")).statusCode).toBe(403);
    await studio("POST", `/galleries/${id}/unlock`, {});
    expect((await dl("b.jpg")).statusCode).toBe(200);

    await studio("PATCH", `/galleries/${id}`, { downloadSize: "web" });
    const web = await dl("b.jpg");
    expect(web.headers["content-type"]).toBe("image/jpeg");
    expect(web.headers["content-disposition"]).toContain('filename="b.jpg"');
  });
});

describe("gallery settings", () => {
  it("keeps downloads locked until paid by default, for new galleries", async () => {
    expect((await studio("GET", "/ingest/settings")).json().defaultDownloadLock).toBe("until_paid");
    await jpeg(path.join(share, "Lock/Gallery/a.jpg"), red);
    const { detail } = await galleryFromShare();
    expect(detail.gallery.downloadLock).toBe("until_paid");
  });

  it("lets the owner rename the delivery folder and choose the default lock", async () => {
    const res = await studio("PUT", "/ingest/settings", { deliveryFolder: "Finals", privateFolders: ["Originals", "Culls"], defaultDownloadLock: "until_paid" });
    expect(res.statusCode).toBe(200);
    expect((await studio("GET", "/ingest/settings")).json()).toEqual({ deliveryFolder: "Finals", privateFolders: ["Originals", "Culls"], defaultDownloadLock: "until_paid", watermarkText: "", webQuality: 88, expiryMonths: 12, expiryReminders: true });
    expect((await studio("PUT", "/ingest/settings", { deliveryFolder: "../x", privateFolders: [], defaultDownloadLock: "none" })).statusCode).toBe(400);

    await jpeg(path.join(share, "Ortiz/Finals/a.jpg"), red);
    const { detail } = await galleryFromShare();
    expect(detail.gallery).toMatchObject({ folderPath: "Ortiz/Finals", downloadLock: "until_paid" });
  });
});

describe("gallery emails", () => {
  const smtp = { host: "smtp.example.com", port: 587, security: "starttls", user: "u", password: "pw-secret", fromName: "Test Studio", fromAddress: "hello@example.com" };
  const red = { r: 200, g: 30, b: 30 };

  it("emails the link, lists what was sent, and tells the studio when favorites arrive", async () => {
    const sent: Array<{ to: unknown; subject: string; text: string }> = [];
    let verified!: Awaited<ReturnType<typeof app.inject>>;
    setTransportFactory(() => ({ sendMail: async (m: { to: unknown; subject: string; text: string }) => (sent.push({ to: m.to, subject: m.subject, text: m.text }), {} as never) }));
    try {
      await jpeg(path.join(share, "Vega/Gallery/a.jpg"), red);
      const { id, slug } = await galleryFromShare();
      app.ctx.settings.set("studio.email", "owner@example.com");
      const body = { to: ["kim@example.com"], subject: "Your photos", message: "Hi Kim,\n\nHere they are." };

      // Each missing piece gets its own plain refusal.
      expect((await studio("POST", `/galleries/${id}/email`, body)).json().error).toBe("not_configured");
      await studio("PUT", "/email", smtp);
      expect((await studio("POST", `/galleries/${id}/email`, body)).json().error).toBe("not_live");
      await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
      expect((await studio("POST", `/galleries/${id}/email`, body)).json().error).toBe("no_url");
      app.ctx.settings.set("internet.publicUrl", "https://photos.example.com");
      expect((await studio("POST", `/galleries/${id}/email`, { ...body, to: ["nope"] })).statusCode).toBe(400);

      const res = await studio("POST", `/galleries/${id}/email`, body);
      expect(res.statusCode).toBe(200);
      expect(res.json().queued).toBe(1);
      await app.ctx.jobs.drain();
      expect(sent[0]!.text).toContain(`https://photos.example.com/g/${slug}`);

      // A registered visitor becomes a suggested recipient.
      await studio("PATCH", `/galleries/${id}`, { registration: "email_name" });
      // With email set up, the address is proven by a code first (SEC-012).
      const asked = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "Lee@Example.com", name: "Lee Park" } });
      expect(asked.statusCode).toBe(202);
      expect(asked.json()).toMatchObject({ verify: true });
      await app.ctx.jobs.drain();
      const code = /is (\d{6})\./.exec(sent.at(-1)!.text)?.[1];
      expect(code).toBeTruthy();
      expect((await app.inject({ method: "POST", url: `/api/g/${slug}/verify`, payload: { email: "Lee@Example.com", name: "Lee Park", code: code === "000000" ? "111111" : "000000" } })).statusCode).toBe(401);
      const ok = await app.inject({ method: "POST", url: `/api/g/${slug}/verify`, payload: { email: "Lee@Example.com", name: "Lee Park", code } });
      expect(ok.statusCode).toBe(200);
      expect(ok.cookies.some((c) => c.name === "op_client")).toBe(true);
      verified = ok;
      const panel = (await studio("GET", `/galleries/${id}/email`)).json();
      expect(panel.recipients).toEqual([{ name: "Lee Park", email: "lee@example.com", contactId: null }]);
      expect(panel.sent.filter((m: { kind: string }) => m.kind === "gallery.share")).toMatchObject([{ to: "kim@example.com", kind: "gallery.share", status: "sent" }]);

      // Sending favorites notifies the studio.
      const detail = (await studio("GET", `/galleries/${id}`)).json();
      const listId = detail.lists[0].id;
      const cookie = `op_client=${verified.cookies.find((c) => c.name === "op_client")!.value}`;
      await app.inject({ method: "PUT", url: `/api/g/${slug}/lists/${listId}/photos/${detail.photos[0].id}`, headers: { cookie }, payload: {} });
      await app.inject({ method: "POST", url: `/api/g/${slug}/lists/${listId}/submit`, headers: { cookie } });
      await app.ctx.jobs.drain();
      const note = sent.find((m) => m.to === "owner@example.com");
      expect(note?.subject).toMatch(/sent favorites/);
      expect(note?.text).toContain(`/studio/galleries/${id}?tab=favorites`);
    } finally {
      setTransportFactory(null);
    }
  });
});

describe("gallery email recipients", () => {
  it("suggests the shoot's main contact, linked people and company members, once each, and skips archived or address-less ones", async () => {
    const type = (await studio("GET", "/shoot-types")).json().types[0];
    const mk = async (b: object) => {
      const r = (await studio("POST", "/contacts", b)).json();
      return (r.contact?.id ?? r.id) as string;
    };
    const main = await mk({ firstName: "Main", lastName: "Contact", email: "main@example.org" });
    const member = await mk({ firstName: "Mia", lastName: "Member", email: "mia@example.org" });
    const noMail = await mk({ firstName: "No", lastName: "Mail" });
    const linked = await mk({ firstName: "Lin", lastName: "Ked", email: "linked@example.org" });
    const org = (await studio("POST", "/households", { name: "Example Co", kind: "company" })).json();
    const orgId = (org.household?.id ?? org.id) as string;
    for (const c of [main, member, noMail]) await studio("PUT", `/households/${orgId}/members/${c}`);
    const made = (await studio("POST", "/shoots", { primaryContactId: main, shootTypeId: type.id, householdId: orgId, events: [{ startsAt: Date.UTC(2026, 10, 20, 15), endsAt: Date.UTC(2026, 10, 20, 17) }] })).json().shoot;
    await studio("PUT", `/shoots/${made.id}/contacts/${linked}`, {});
    await jpeg(path.join(share, made.folder.path, "Gallery/a.jpg"), red);
    await studio("POST", "/ingest/rescan");
    await app.ctx.jobs.drain();
    const gid = (await studio("GET", "/galleries")).json().galleries[0].id;
    const panel = (await studio("GET", `/galleries/${gid}/email`)).json();
    expect(panel.shootId).toBe(made.id);
    expect(panel.recipients.map((r: { email: string }) => r.email).sort()).toEqual(["linked@example.org", "main@example.org", "mia@example.org"]);
  });
});

describe("visitor email proof (SEC-012)", () => {
  it("won't let a visitor act as an address they can't read, and locks out guessing", async () => {
    const smtp = { host: "smtp.example.com", port: 587, security: "starttls", user: "u", password: "pw-secret", fromName: "Test Studio", fromAddress: "hello@example.com" };
    const sent: Array<{ text: string }> = [];
    setTransportFactory(() => ({ sendMail: async (m: { text: string }) => (sent.push({ text: m.text }), {} as never) }));
    try {
      await jpeg(path.join(share, "Ortiz/Gallery/a.jpg"), red);
      const { id, slug } = await galleryFromShare();
      await studio("PUT", "/email", smtp);
      await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
      const identify = () => app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "victim@example.com" } });
      const verify = (code: string) => app.inject({ method: "POST", url: `/api/g/${slug}/verify`, payload: { email: "victim@example.com", code } });

      const asked = await identify();
      expect(asked.statusCode).toBe(202);
      expect(asked.cookies.some((c) => c.name === "op_client")).toBe(false);
      // No cookie means no favorites: the visitor is still anonymous.
      expect((await app.inject({ method: "GET", url: `/api/g/${slug}` })).json().me.email).toBeNull();
      await app.ctx.jobs.drain();
      const code = /is (\d{6})\./.exec(sent.at(-1)!.text)![1]!;
      const bad = code === "123456" ? "654321" : "123456";
      for (let i = 0; i < 5; i++) expect((await verify(bad)).statusCode).toBe(401);
      // After five wrong tries even the right code is refused for a while.
      expect((await verify(code)).statusCode).toBe(429);
    } finally {
      setTransportFactory(null);
    }
  });
});

describe("incoming", () => {
  it("groups camera files by folder, suggests the shoot for that day, and moves RAWs safely", async () => {
    const incoming = app.ctx.config.incomingDir;
    const day = Date.UTC(2026, 10, 14, 18, 0);
    const contact = (await studio("POST", "/contacts", { firstName: "Jane", lastName: "Smith" })).json().id;
    const type = (await studio("GET", "/shoot-types")).json().types[0].id;
    const made = (await studio("POST", "/shoots", { primaryContactId: contact, shootTypeId: type, events: [{ startsAt: day, endsAt: day + 3_600_000 }] })).json().shoot;
    expect(made.folderPath).toBeTruthy();

    fs.mkdirSync(path.join(incoming, "Z9/2026-11-14"), { recursive: true });
    const old = new Date(Date.now() - 60_000);
    for (const n of ["DSC_0001.jpg", "DSC_0002.jpg"]) {
      const f = path.join(incoming, "Z9/2026-11-14", n);
      await jpeg(f, red);
      fs.utimesSync(f, old, old);
    }
    fs.writeFileSync(path.join(incoming, "Z9/2026-11-14/notes.txt"), "ignore me");
    const fresh = path.join(incoming, "Z9/2026-11-14/DSC_0003.jpg");
    await jpeg(fresh, red);
    fs.utimesSync(fresh, new Date(), new Date());

    const list = (await studio("GET", "/incoming")).json();
    expect(list.total).toBe(3);
    expect(list.groups).toHaveLength(1);
    expect(list.groups[0]).toMatchObject({ key: "Z9/2026-11-14", date: "2026-11-14", suggestions: [{ id: made.id }] });
    expect(list.groups[0].files.map((f: { ready: boolean }) => f.ready)).toEqual([true, true, false]);

    // A file that's still arriving, a path outside Incoming, and a missing shoot are all refused politely.
    const res = (await studio("POST", "/incoming/move", { shootId: made.id, paths: ["Z9/2026-11-14/DSC_0001.jpg", "Z9/2026-11-14/DSC_0003.jpg", "../escape.jpg"] })).json();
    expect(res.moved).toBe(1);
    expect(res.skipped.map((s: { path: string }) => s.path).sort()).toEqual(["../escape.jpg", "Z9/2026-11-14/DSC_0003.jpg"]);
    const raw = path.join(share, made.folderPath, "Originals/RAW");
    expect(fs.readdirSync(raw)).toEqual(["DSC_0001.jpg"]);
    expect(fs.existsSync(path.join(incoming, "Z9/2026-11-14/DSC_0001.jpg"))).toBe(false);
    expect((await studio("POST", "/incoming/move", { shootId: "nope", paths: ["x.jpg"] })).statusCode).toBe(404);

    // The same name is never overwritten, and the emptied day folder is tidied away.
    await jpeg(path.join(incoming, "again/DSC_0001.jpg"), red);
    fs.utimesSync(path.join(incoming, "again/DSC_0001.jpg"), old, old);
    await studio("POST", "/incoming/move", { shootId: made.id, paths: ["again/DSC_0001.jpg"] });
    expect(fs.readdirSync(raw).sort()).toEqual(["DSC_0001 (2).jpg", "DSC_0001.jpg"]);
    expect(fs.existsSync(path.join(incoming, "again"))).toBe(false);
  });
});

describe("deleting from incoming", () => {
  it("moves photos to a 7-day trash, leaves arriving files alone, and refuses paths outside Incoming", async () => {
    const incoming = app.ctx.config.incomingDir;
    const old = new Date(Date.now() - 60_000);
    for (const n of ["Sprout Import/Gal A/1.jpg", "Sprout Import/Gal A/2.jpg", "Sprout Import/Gal A/3.jpg", "loose.jpg"]) {
      await jpeg(path.join(incoming, n), red);
      fs.utimesSync(path.join(incoming, n), old, old);
    }
    const fresh = path.join(incoming, "Sprout Import/Gal A/new.jpg");
    await jpeg(fresh, red);
    fs.utimesSync(fresh, new Date(), new Date());

    expect((await app.inject({ method: "POST", url: "/api/studio/incoming/delete", payload: { paths: ["loose.jpg"] } })).statusCode).toBe(401);
    expect((await studio("POST", "/incoming/delete", { paths: [] })).statusCode).toBe(400);

    const r = (await studio("POST", "/incoming/delete", { paths: ["Sprout Import/Gal A/1.jpg", "Sprout Import/Gal A/new.jpg", "loose.jpg", "../escape.jpg", "Sprout Import/.deleted/x.jpg", "gone.jpg"] })).json();
    expect(r.deleted).toBe(2);
    expect(r.keepDays).toBe(7);
    expect(r.skipped.map((s: { path: string }) => s.path).sort()).toEqual(["../escape.jpg", "Sprout Import/.deleted/x.jpg", "Sprout Import/Gal A/new.jpg", "gone.jpg"].sort());
    expect(fs.existsSync(path.join(incoming, "loose.jpg"))).toBe(false);
    expect(fs.existsSync(path.join(incoming, "Sprout Import/.deleted/Gal A/1.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(incoming, ".deleted/loose.jpg"))).toBe(true);
    expect(fs.existsSync(fresh)).toBe(true);

    const list = (await studio("GET", "/incoming")).json();
    expect(list.total).toBe(3); // 2 and 3 and the arriving one; trashed photos are not listed
    // The trash is swept after a week, including the one for loose files.
    const { sweepTrash } = await import("../src/upload/files.js");
    expect(sweepTrash(incoming, 7 * 86_400_000, Date.now() + 8 * 86_400_000)).toBe(2);
    expect(fs.existsSync(path.join(incoming, ".deleted/loose.jpg"))).toBe(false);
  });
});

describe("deleting a disliked photo", () => {
  it("removes the file, its previews and its favorites for good, and only for staff", async () => {
    await jpeg(path.join(share, "Moss/Gallery/a.jpg"), red);
    await jpeg(path.join(share, "Moss/Gallery/b.jpg"), blue);
    const { id, slug, detail } = await galleryFromShare();
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    const a = detail.photos.find((p: { filename: string }) => p.filename === "a.jpg");

    // Staff see the delete switch, clients never do.
    const asStaff = await app.inject({ url: `/api/g/${slug}`, headers: { cookie: staff } });
    expect(asStaff.json().gallery.staffId).toBe(id);
    expect((await app.inject({ url: `/api/g/${slug}` })).json().gallery.staffId).toBeNull();

    expect((await app.inject({ method: "DELETE", url: `/api/studio/galleries/${id}/photos/${a.id}` })).statusCode).toBe(401);
    expect((await studio("DELETE", `/galleries/${id}/photos/${a.id}`)).json()).toEqual({ ok: true });
    expect(fs.existsSync(path.join(share, "Moss/Gallery/a.jpg"))).toBe(false);
    expect(fs.existsSync(path.join(share, "Moss/Gallery/b.jpg"))).toBe(true);
    expect((await studio("DELETE", `/galleries/${id}/photos/${a.id}`)).statusCode).toBe(404);
    const after = (await studio("GET", `/galleries/${id}`)).json();
    expect(after.photos.map((p: { filename: string }) => p.filename)).toEqual(["b.jpg"]);
    expect(after.gallery.coverPhotoId).toBe(after.photos[0].id);
  });
});

describe("activity", () => {
  it("lists visits, downloads, sent favorites and registrations, newest first", async () => {
    await jpeg(path.join(share, "Nair/Gallery/a.jpg"), red);
    const { id, slug, detail } = await galleryFromShare();
    await studio("PATCH", `/galleries/${id}`, { registration: "email_name" });
    await studio("POST", `/galleries/${id}/publish`, { downloadLock: "none" });
    await studio("PATCH", `/galleries/${id}`, { downloadSize: "full" });
    expect((await app.inject({ url: `/api/studio/galleries/${id}/activity` })).statusCode).toBe(401);

    const who = await app.inject({ method: "POST", url: `/api/g/${slug}/identify`, payload: { email: "Ann@Example.com", name: "Ann Nair" } });
    const cookie = `op_client=${who.cookies.find((c) => c.name === "op_client")!.value}`;
    await app.inject({ url: `/api/g/${slug}`, headers: { cookie } });
    const photoId = detail.photos[0].id;
    await app.inject({ url: `/api/g/${slug}/photos/${photoId}/download`, headers: { cookie } });
    const listId = (await studio("GET", `/galleries/${id}`)).json().lists[0].id;
    await app.inject({ method: "PUT", url: `/api/g/${slug}/lists/${listId}/photos/${photoId}`, headers: { cookie }, payload: {} });
    await app.inject({ method: "POST", url: `/api/g/${slug}/lists/${listId}/submit`, headers: { cookie } });

    const a = (await studio("GET", `/galleries/${id}/activity`)).json();
    expect(a.summary).toMatchObject({ views: 1, downloads: 1, favoritesSent: 1, registered: 1, people: 1 });
    const kinds = a.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["view", "download", "favorites", "registered", "shared"]));
    expect(a.events.find((e: { kind: string }) => e.kind === "download")).toMatchObject({ who: "ann@example.com", text: "Downloaded a.jpg" });
    expect(a.events.find((e: { kind: string }) => e.kind === "favorites").text).toBe('Sent 1 photo from "Favorites"');
    const times = a.events.map((e: { at: number }) => e.at);
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });
});

describe("photos moved out of the folder", () => {
  it("lists them as missing, and removing them clears covers and the emptied root set but keeps everything else", async () => {
    await jpeg(path.join(share, "Moved/a.jpg"), red);
    await jpeg(path.join(share, "Moved/b.jpg"), blue);
    await jpeg(path.join(share, "Moved/Sub/c.jpg"), green);
    const { id, detail } = await galleryFromShare();
    const photo = (name: string) => detail.photos.find((x: { filename: string }) => x.filename === name).id;
    await studio("PATCH", `/galleries/${id}`, { coverPhotoId: photo("a.jpg") });

    fs.rmSync(path.join(share, "Moved/a.jpg"));
    fs.rmSync(path.join(share, "Moved/b.jpg"));
    await studio("POST", `/galleries/${id}/rescan`);
    const before = (await studio("GET", `/galleries/${id}`)).json();
    expect(before.photos.filter((p: { state: string }) => p.state === "missing")).toHaveLength(2);

    const res = (await studio("POST", `/galleries/${id}/photos/remove-missing`)).json();
    expect(res.removed).toBe(2);
    expect(res.removedSets).toBe(1);
    expect(res.photos.map((p: { filename: string }) => p.filename)).toEqual(["c.jpg"]);
    expect(res.sets.map((s: { name: string }) => s.name)).toEqual(["Sub"]);
    expect(res.gallery.coverPhotoId).toBe(photo("c.jpg")); // the cover that pointed at a.jpg falls back to a photo that exists

    // Nothing left to remove: a second call is a no-op.
    expect((await studio("POST", `/galleries/${id}/photos/remove-missing`)).json().removed).toBe(0);
    expect((await app.inject({ method: "POST", url: `/api/studio/galleries/${id}/photos/remove-missing` })).statusCode).toBe(401);
  });

  it("keeps a photo that came back to the folder", async () => {
    await jpeg(path.join(share, "Back/a.jpg"), red);
    await jpeg(path.join(share, "Back/b.jpg"), blue);
    const { id } = await galleryFromShare();
    const hold = path.join(root, "held.jpg");
    fs.renameSync(path.join(share, "Back/a.jpg"), hold);
    await studio("POST", `/galleries/${id}/rescan`);
    fs.renameSync(hold, path.join(share, "Back/a.jpg"));
    const res = (await studio("POST", `/galleries/${id}/photos/remove-missing`)).json();
    expect(res.removed).toBe(0);
    expect(res.photos.map((p: { filename: string }) => p.filename).sort()).toEqual(["a.jpg", "b.jpg"]);
  });
});

describe("folder covers", () => {
  it("keeps a folder's chosen cover after saving, reloading and rescanning", async () => {
    for (const set of ["4x5 Crop", "Square Crop"]) {
      await jpeg(path.join(share, `Headshots/${set}/a.jpg`), red);
      await jpeg(path.join(share, `Headshots/${set}/b.jpg`), blue);
    }
    const { id, detail } = await galleryFromShare();
    const square = detail.sets.find((s: { name: string }) => s.name === "Square Crop");
    const second = detail.photos.filter((p: { setId: string }) => p.setId === square.id).find((p: { filename: string }) => p.filename === "b.jpg");
    const res = await studio("PATCH", `/galleries/${id}/sets/${square.id}`, { coverPhotoId: second.id, coverFocalX: 50, coverFocalY: 50 });
    expect(res.statusCode).toBe(200);
    const coverOf = async () => (await studio("GET", `/galleries/${id}`)).json().sets.find((s: { id: string }) => s.id === square.id).coverPhotoId;
    expect(await coverOf()).toBe(second.id);
    await studio("POST", `/galleries/${id}/rescan`);
    await app.ctx.jobs.drain();
    expect(await coverOf()).toBe(second.id);
  });
});
