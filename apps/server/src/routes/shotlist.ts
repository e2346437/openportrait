import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { requireUser } from "../auth.js";
import * as sheet from "../domain/sheet.js";
import * as shotlist from "../domain/shotlist.js";
import { parse } from "../validate.js";
import { serviceContext } from "./crm.js";

const MAX_BYTES = 12 * 1024 * 1024;
const Kind = z.enum(["people_group", "person", "location", "spot", "shot_group", "pose"]);
const Add = z.object({
  kind: Kind,
  parentId: z.string().nullish(),
  name: z.string().max(160),
  age: z.string().max(40).nullish(),
  note: z.string().max(2000).nullish(),
  contactId: z.string().nullish(),
});
const Patch = z.object({
  name: z.string().max(160).optional(),
  age: z.string().max(40).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  done: z.boolean().optional(),
  contactId: z.string().nullable().optional(),
  photoId: z.string().nullable().optional(),
  personIds: z.array(z.string()).max(200).optional(),
});
const Move = z.object({ parentId: z.string().nullable().optional(), index: z.number().int().min(0).max(1000) });

/** A shoot's shot list: people, then locations, spots, shot groups and poses, with example photos. */
export async function shotListRoutes(app: FastifyInstance) {
  const ctx = (req: Parameters<typeof serviceContext>[1]) => serviceContext(app, req);
  app.addHook("preHandler", requireUser);
  app.addContentTypeParser(["image/png", "image/jpeg", "image/webp"], { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));
  const p = (req: { params: unknown }) => req.params as { id: string; nodeId: string; photoId: string };

  app.get("/shoots/:id/shot-list", async (req) => ({ nodes: shotlist.listShotList(ctx(req), p(req).id) }));
  app.post("/shoots/:id/shot-list", async (req, reply) => {
    const b = parse(Add, req.body, reply);
    if (!b) return;
    return reply.code(201).send(shotlist.addShotNode(ctx(req), p(req).id, b));
  });
  app.patch("/shoots/:id/shot-list/:nodeId", async (req, reply) => {
    const b = parse(Patch, req.body, reply);
    if (!b) return;
    return shotlist.updateShotNode(ctx(req), p(req).id, p(req).nodeId, b);
  });
  app.post("/shoots/:id/shot-list/:nodeId/move", async (req, reply) => {
    const b = parse(Move, req.body, reply);
    if (!b) return;
    return { nodes: shotlist.moveShotNode(ctx(req), p(req).id, p(req).nodeId, b) };
  });
  app.delete("/shoots/:id/shot-list/:nodeId", async (req) => shotlist.removeShotNode(ctx(req), p(req).id, p(req).nodeId));

  /** Upload an example photo. It is resized to fit 1200 px and stored as a JPEG; the response is its id, to put on a node. */
  app.put("/shoots/:id/shot-list-photos", async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "invalid", message: "Upload a PNG, JPEG or WebP image." });
    let jpeg: Buffer;
    try {
      jpeg = await sharp(req.body).rotate().resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    } catch {
      return reply.code(400).send({ error: "invalid", message: "That file couldn't be read as an image." });
    }
    return reply.code(201).send({ photoId: shotlist.savePhoto(ctx(req), p(req).id, jpeg) });
  });
  /** Use a photo from one of the studio's galleries as an example photo. The copy is resized and kept with the shoot. */
  app.post("/shoots/:id/shot-list-photos/from-gallery", async (req, reply) => {
    const b = parse(z.object({ photoId: z.string().max(100) }), req.body, reply);
    if (!b) return;
    const row = app.ctx.db.select().from(tables.photo).where(eq(tables.photo.id, b.photoId)).get();
    if (!row || row.state === "missing") return reply.code(404).send({ error: "not_found", message: "That photo isn't available." });
    let jpeg: Buffer;
    const src = await app.ctx.originals.materialize(row).catch(() => null);
    if (!src) return reply.code(409).send({ error: "unavailable", message: "That photo's original isn't available right now." });
    try {
      jpeg = await sharp(src.file, { failOn: "none" }).rotate().resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    } catch {
      return reply.code(400).send({ error: "invalid", message: "That photo couldn't be read." });
    } finally {
      src.cleanup();
    }
    return reply.code(201).send({ photoId: shotlist.savePhoto(ctx(req), p(req).id, jpeg) });
  });
  app.get("/shoots/:id/shot-list-photos/:photoId", async (req, reply) => {
    const row = shotlist.getPhoto(ctx(req), p(req).id, p(req).photoId);
    reply.header("Content-Type", row.mime);
    reply.header("Cache-Control", "private, max-age=31536000, immutable");
    return reply.send(row.data);
  });

  // The combined run sheet and shot list: a staff preview, a private link, and email.
  app.get("/shoots/:id/sheet", async (req) => sheet.buildSheet(ctx(req), p(req).id, (req.query as { notes?: string }).notes === "1"));
  app.get("/shoots/:id/sheet/shares", async (req) => ({ shares: sheet.listShares(ctx(req), p(req).id) }));
  app.post("/shoots/:id/sheet/shares", async (req, reply) => {
    const b = parse(z.object({ includeNotes: z.boolean() }), req.body, reply);
    if (!b) return;
    return reply.code(201).send(sheet.ensureShare(ctx(req), p(req).id, b.includeNotes));
  });
  app.delete("/shoots/:id/sheet/shares/:shareId", async (req) => sheet.revokeShare(ctx(req), p(req).id, (req.params as { shareId: string }).shareId));
  app.post("/shoots/:id/sheet/email", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(z.object({ to: z.array(z.string().max(254)).max(10), message: z.string().max(2000).optional(), includeNotes: z.boolean() }), req.body, reply);
    if (!b) return;
    return sheet.emailSheet(ctx(req), p(req).id, b);
  });

  // The studio's pose library.
  app.get("/pose-library", async (req) => ({ poses: shotlist.listPoseLibrary(ctx(req)) }));
  app.post("/shoots/:id/shot-list/:nodeId/save-to-library", async (req, reply) => reply.code(201).send(shotlist.savePoseToLibrary(ctx(req), p(req).id, p(req).nodeId)));
  app.delete("/pose-library/:libId", async (req) => shotlist.removeFromLibrary(ctx(req), (req.params as { libId: string }).libId));
  app.get("/pose-library/:libId/photo", async (req, reply) => {
    const row = shotlist.libraryPhoto(ctx(req), (req.params as { libId: string }).libId);
    reply.header("Content-Type", row.mime);
    reply.header("Cache-Control", "private, no-cache");
    return reply.send(row.data);
  });
  app.post("/shoots/:id/shot-list/:nodeId/add-from-library", async (req, reply) => {
    const b = parse(z.object({ poseIds: z.array(z.string()).min(1).max(50) }), req.body, reply);
    if (!b) return;
    return { nodes: shotlist.addLibraryPoses(ctx(req), p(req).id, p(req).nodeId, b.poseIds) };
  });
}
