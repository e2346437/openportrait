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
  const config = loadConfig({ OPENPORTRAIT_DATA_ROOT: root, WEB_DIR: path.join(root, "web") });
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
