import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "@openportrait/config";
import { buildApp } from "../src/app.js";

let app: FastifyInstance;
let cookie: string;
let root: string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "op-shot-"));
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web"), INGEST_SETTLE_SECONDS: "0" });
  fs.mkdirSync(config.galleriesDir, { recursive: true });
  app = await buildApp({ config, startBackground: false, setupCode: null, logger: false });
  const res = await app.inject({ method: "POST", url: "/api/studio/setup", payload: { studioName: "Lumen Studio", ownerName: "Pat", email: "pat@example.com", password: "correct horse battery", timezone: "America/Chicago" } });
  cookie = `op_session=${res.cookies.find((c) => c.name === "op_session")!.value}`;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const staff = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) => {
  const r = await app.inject({ method, url: `/api/studio${url}`, payload: payload as object, headers: { cookie } });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
async function makeShoot() {
  const type = (await staff("GET", "/shoot-types")).body.types[0].id as string;
  const contact = (await staff("POST", "/contacts", { firstName: "Jane", lastName: "Smith", email: "jane@example.com" })).body.id as string;
  return (await staff("POST", "/shoots", { subject: "Smith wedding", shootTypeId: type, primaryContactId: contact })).body.shoot.id as string;
}
const add = async (id: string, body: object) => (await staff("POST", `/shoots/${id}/shot-list`, body)).body;

describe("shoot shot list", () => {
  it("builds people groups and a location > spot > group > pose tree", async () => {
    const id = await makeShoot();
    expect((await staff("GET", `/shoots/${id}/shot-list`)).body.nodes).toEqual([]);
    const pg = await add(id, { kind: "people_group", name: "Bride's family" });
    const mum = await add(id, { kind: "person", parentId: pg.id, name: "Ann", age: "62", note: "Divorced, sits apart from Dad" });
    expect(mum.age).toBe("62");
    const loc = await add(id, { kind: "location", name: "The pier" });
    const spot = await add(id, { kind: "spot", parentId: loc.id, name: "Lighthouse" });
    const grp = await add(id, { kind: "shot_group", parentId: spot.id, name: "Bride and Mum" });
    const pose = await add(id, { kind: "pose", parentId: grp.id, name: "Walking, laughing" });
    expect(pose.done).toBe(false);
    const withPeople = await staff("PATCH", `/shoots/${id}/shot-list/${grp.id}`, { personIds: [mum.id] });
    expect(withPeople.body.personIds).toEqual([mum.id]);
    const ticked = await staff("PATCH", `/shoots/${id}/shot-list/${pose.id}`, { done: true });
    expect(ticked.body.done).toBe(true);
  });

  it("refuses items in the wrong place", async () => {
    const id = await makeShoot();
    const loc = await add(id, { kind: "location", name: "Park" });
    expect((await staff("POST", `/shoots/${id}/shot-list`, { kind: "pose", parentId: loc.id, name: "x" })).status).toBe(400);
    expect((await staff("POST", `/shoots/${id}/shot-list`, { kind: "spot", name: "x" })).status).toBe(400);
    expect((await staff("POST", `/shoots/${id}/shot-list`, { kind: "location", name: "  " })).status).toBe(400);
    expect((await staff("PATCH", `/shoots/${id}/shot-list/${loc.id}`, { done: true })).status).toBe(400);
  });

  it("reorders within a list and moves a spot to another location", async () => {
    const id = await makeShoot();
    const a = await add(id, { kind: "location", name: "A" });
    const b = await add(id, { kind: "location", name: "B" });
    const s1 = await add(id, { kind: "spot", parentId: a.id, name: "S1" });
    const moved = await staff("POST", `/shoots/${id}/shot-list/${b.id}/move`, { parentId: null, index: 0 });
    const tops = (moved.body.nodes as Array<{ id: string; kind: string; position: number }>).filter((n) => n.kind === "location").sort((x, y) => x.position - y.position);
    expect(tops.map((n) => n.id)).toEqual([b.id, a.id]);
    const over = await staff("POST", `/shoots/${id}/shot-list/${s1.id}/move`, { parentId: b.id, index: 0 });
    expect((over.body.nodes as Array<{ id: string; parentId: string }>).find((n) => n.id === s1.id)!.parentId).toBe(b.id);
    expect((await staff("POST", `/shoots/${id}/shot-list/${s1.id}/move`, { parentId: s1.id, index: 0 })).status).toBe(400);
  });

  it("deletes a branch with everything inside it and keeps other shoots apart", async () => {
    const id = await makeShoot();
    const other = await makeShoot();
    const loc = await add(id, { kind: "location", name: "A" });
    const spot = await add(id, { kind: "spot", parentId: loc.id, name: "S" });
    expect((await staff("DELETE", `/shoots/${other}/shot-list/${spot.id}`)).status).toBe(404);
    await staff("DELETE", `/shoots/${id}/shot-list/${loc.id}`);
    expect((await staff("GET", `/shoots/${id}/shot-list`)).body.nodes).toEqual([]);
  });

  it("stores an uploaded example photo and drops it when its node goes", async () => {
    const id = await makeShoot();
    const png = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: "#c47a5a" } }).png().toBuffer();
    const up = await app.inject({ method: "PUT", url: `/api/studio/shoots/${id}/shot-list-photos`, payload: png, headers: { cookie, "content-type": "image/png" } });
    expect(up.statusCode).toBe(201);
    const { photoId } = up.json() as { photoId: string };
    const loc = await add(id, { kind: "location", name: "A" });
    await staff("PATCH", `/shoots/${id}/shot-list/${loc.id}`, { photoId });
    const got = await app.inject({ method: "GET", url: `/api/studio/shoots/${id}/shot-list-photos/${photoId}`, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect((await sharp(got.rawPayload).metadata()).width).toBe(1200);
    await staff("DELETE", `/shoots/${id}/shot-list/${loc.id}`);
    expect((await app.inject({ method: "GET", url: `/api/studio/shoots/${id}/shot-list-photos/${photoId}`, headers: { cookie } })).statusCode).toBe(404);
    const bad = await app.inject({ method: "PUT", url: `/api/studio/shoots/${id}/shot-list-photos`, payload: Buffer.from("nope"), headers: { cookie, "content-type": "image/png" } });
    expect(bad.statusCode).toBe(400);
  });

  it("requires sign-in", async () => {
    const id = await makeShoot();
    expect((await app.inject({ method: "GET", url: `/api/studio/shoots/${id}/shot-list` })).statusCode).toBe(401);
  });
});

import { setTransportFactory } from "../src/domain/email.js";

describe("shared run sheet", () => {
  const pub = async (url: string) => {
    const r = await app.inject({ method: "GET", url: `/api/public${url}` });
    return { status: r.statusCode, body: r.body && r.headers["content-type"]?.toString().includes("json") ? r.json() : null, raw: r };
  };
  async function seed() {
    const id = await makeShoot();
    await staff("POST", `/shoots/${id}/run-sheet`, { startMinutes: 600, title: "First look", notes: "Bring the 85mm" });
    const pg = await add(id, { kind: "people_group", name: "Family" });
    const person = await add(id, { kind: "person", parentId: pg.id, name: "Ann", age: "62", note: "Divorced, keep apart from Dad" });
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#336699" } }).png().toBuffer();
    const up = await app.inject({ method: "PUT", url: `/api/studio/shoots/${id}/shot-list-photos`, payload: png, headers: { cookie, "content-type": "image/png" } });
    const { photoId } = up.json() as { photoId: string };
    await staff("PATCH", `/shoots/${id}/shot-list/${person.id}`, { photoId });
    return { id, photoId };
  }

  it("a link without notes carries no notes, phone numbers or contact links; with notes it does", async () => {
    const { id, photoId } = await seed();
    const link = (await staff("POST", `/shoots/${id}/sheet/shares`, { includeNotes: false })).body as { url: string };
    const token = link.url.split("/sheet/")[1]!;
    const view = (await pub(`/sheet/${token}`)).body;
    expect(JSON.stringify(view)).not.toContain("Divorced");
    expect(JSON.stringify(view)).not.toContain("85mm");
    expect(view.nodes.find((n: { kind: string }) => n.kind === "person").age).toBe("62");
    expect(view.client.phone).toBeNull();
    expect((await pub(`/sheet/${token}/photo/${photoId}`)).status).toBe(200);
    const withNotes = (await staff("POST", `/shoots/${id}/sheet/shares`, { includeNotes: true })).body as { url: string };
    const full = (await pub(`/sheet/${withNotes.url.split("/sheet/")[1]}`)).body;
    expect(JSON.stringify(full)).toContain("Divorced");
    expect(JSON.stringify(full)).toContain("85mm");
  });

  it("reuses a live link, and turning it off makes the page and photos disappear", async () => {
    const { id, photoId } = await seed();
    const a = (await staff("POST", `/shoots/${id}/sheet/shares`, { includeNotes: false })).body as { id: string; url: string };
    const b = (await staff("POST", `/shoots/${id}/sheet/shares`, { includeNotes: false })).body as { id: string };
    expect(b.id).toBe(a.id);
    const token = a.url.split("/sheet/")[1]!;
    await staff("DELETE", `/shoots/${id}/sheet/shares/${a.id}`);
    expect((await pub(`/sheet/${token}`)).status).toBe(404);
    expect((await pub(`/sheet/${token}/photo/${photoId}`)).status).toBe(404);
    expect((await staff("GET", `/shoots/${id}/sheet/shares`)).body.shares).toEqual([]);
  });

  it("serves nothing for a wrong token, and no other shoot's photo through a valid link", async () => {
    const { id } = await seed();
    const other = await seed();
    expect((await pub("/sheet/not-a-real-token")).status).toBe(404);
    const a = (await staff("POST", `/shoots/${id}/sheet/shares`, { includeNotes: true })).body as { url: string };
    expect((await pub(`/sheet/${a.url.split("/sheet/")[1]}/photo/${other.photoId}`)).status).toBe(404);
  });

  it("emails the link through the studio mailbox, without notes unless asked, and says plainly when email isn't set up", async () => {
    const { id } = await seed();
    expect((await staff("POST", `/shoots/${id}/sheet/email`, { to: ["a@example.com"], includeNotes: false })).status).toBe(409);
    const sent: Array<{ to: unknown; subject: string; text: string }> = [];
    setTransportFactory(() => ({ sendMail: async (m: { to: unknown; subject: string; text: string }) => (sent.push({ to: m.to, subject: m.subject, text: m.text }), {} as never) }));
    try {
      const saved = await app.inject({ method: "PUT", url: "/api/studio/email", headers: { cookie }, payload: { host: "smtp.example.com", port: 587, security: "starttls", user: "u", password: "pw-secret", fromName: "Test Studio", fromAddress: "hello@example.com" } });
      expect(saved.statusCode).toBe(200);
      expect((await staff("POST", `/shoots/${id}/sheet/email`, { to: [], includeNotes: false })).status).toBe(400);
      expect((await staff("POST", `/shoots/${id}/sheet/email`, { to: ["nope"], includeNotes: false })).status).toBe(400);
      expect((await staff("POST", `/shoots/${id}/sheet/email`, { to: ["a@example.com"], includeNotes: false })).body.error).toBe("no_url");
      app.ctx.settings.set("internet.publicUrl", "https://photos.example.com");
      const ok = await staff("POST", `/shoots/${id}/sheet/email`, { to: ["a@example.com", "A@example.com"], message: "See you there", includeNotes: false });
      expect(ok.status).toBe(200);
      expect(ok.body.queued).toBe(1);
      await app.ctx.jobs.drain();
      expect(sent.length).toBe(1);
      expect(sent[0]!.text).toContain("https://photos.example.com/sheet/");
      expect(sent[0]!.text).toContain("See you there");
      expect(sent[0]!.text).not.toContain("85mm");
    } finally {
      setTransportFactory(null);
    }
  });
});

describe("example photos from galleries and the pose library", () => {
  async function galleryPhotoId() {
    const config = app.ctx.config;
    const dir = path.join(config.galleriesDir, "2026", "Pier test");
    fs.mkdirSync(dir, { recursive: true });
    await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#30a060" } }).jpeg().toFile(path.join(dir, "a.jpg"));
    await staff("POST", "/ingest/rescan").catch(() => null);
    const rescan = await app.inject({ method: "POST", url: "/api/studio/ingest/rescan", headers: { cookie } });
    expect(rescan.statusCode).toBe(200);
    const folders = (await app.inject({ method: "GET", url: "/api/studio/ingest/folders", headers: { cookie } })).json().folders;
    const created = (await app.inject({ method: "POST", url: `/api/studio/ingest/folders/${folders[0].id}/gallery`, payload: {}, headers: { cookie } })).json();
    await app.ctx.jobs.drain();
    const detail = (await app.inject({ method: "GET", url: `/api/studio/galleries/${created.galleryId}`, headers: { cookie } })).json();
    return detail.photos[0].id as string;
  }

  it("copies a gallery photo to the shoot, resized, and refuses a photo that does not exist", async () => {
    const id = await makeShoot();
    const photoId = await galleryPhotoId();
    const res = await app.inject({ method: "POST", url: `/api/studio/shoots/${id}/shot-list-photos/from-gallery`, payload: { photoId }, headers: { cookie } });
    expect(res.statusCode).toBe(201);
    const copy = await app.inject({ method: "GET", url: `/api/studio/shoots/${id}/shot-list-photos/${res.json().photoId}`, headers: { cookie } });
    expect((await sharp(copy.rawPayload).metadata()).width).toBe(1200);
    const none = await app.inject({ method: "POST", url: `/api/studio/shoots/${id}/shot-list-photos/from-gallery`, payload: { photoId: "nope" }, headers: { cookie } });
    expect(none.statusCode).toBe(404);
  });

  it("saves a pose to the library with its own photo copy, and adds it to another shoot's shot group", async () => {
    const a = await makeShoot();
    const b = await makeShoot();
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#aa5533" } }).png().toBuffer();
    const up = await app.inject({ method: "PUT", url: `/api/studio/shoots/${a}/shot-list-photos`, payload: png, headers: { cookie, "content-type": "image/png" } });
    const { photoId } = up.json() as { photoId: string };
    const loc = await add(a, { kind: "location", name: "L" });
    const spot = await add(a, { kind: "spot", parentId: loc.id, name: "S" });
    const grp = await add(a, { kind: "shot_group", parentId: spot.id, name: "G" });
    const pose = await add(a, { kind: "pose", parentId: grp.id, name: "Over the shoulder", note: "Chin down" });
    await staff("PATCH", `/shoots/${a}/shot-list/${pose.id}`, { photoId });
    const saved = await staff("POST", `/shoots/${a}/shot-list/${pose.id}/save-to-library`);
    expect(saved.status).toBe(201);
    expect(saved.body.hasPhoto).toBe(true);
    expect((await staff("POST", `/shoots/${a}/shot-list/${grp.id}/save-to-library`)).status).toBe(400);
    // The library keeps working after the first shoot's list is emptied.
    await staff("DELETE", `/shoots/${a}/shot-list/${loc.id}`);
    expect((await app.inject({ method: "GET", url: `/api/studio/pose-library/${saved.body.id}/photo`, headers: { cookie } })).statusCode).toBe(200);
    const l2 = await add(b, { kind: "location", name: "L2" });
    const s2 = await add(b, { kind: "spot", parentId: l2.id, name: "S2" });
    const g2 = await add(b, { kind: "shot_group", parentId: s2.id, name: "G2" });
    expect((await staff("POST", `/shoots/${b}/shot-list/${s2.id}/add-from-library`, { poseIds: [saved.body.id] })).status).toBe(400);
    const added = await staff("POST", `/shoots/${b}/shot-list/${g2.id}/add-from-library`, { poseIds: [saved.body.id] });
    const p2 = (added.body.nodes as Array<{ kind: string; name: string; note: string; photoId: string; parentId: string }>).find((n) => n.kind === "pose")!;
    expect(p2).toMatchObject({ name: "Over the shoulder", note: "Chin down", parentId: g2.id });
    expect((await app.inject({ method: "GET", url: `/api/studio/shoots/${b}/shot-list-photos/${p2.photoId}`, headers: { cookie } })).statusCode).toBe(200);
    expect((await staff("GET", "/pose-library")).body.poses).toHaveLength(1);
    await staff("DELETE", `/pose-library/${saved.body.id}`);
    expect((await staff("GET", "/pose-library")).body.poses).toEqual([]);
    // The shoot's copy of the photo survives the library entry being deleted.
    expect((await app.inject({ method: "GET", url: `/api/studio/shoots/${b}/shot-list-photos/${p2.photoId}`, headers: { cookie } })).statusCode).toBe(200);
  });
});
