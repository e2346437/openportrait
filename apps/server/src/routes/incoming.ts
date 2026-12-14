import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth.js";
import { tables } from "@openportrait/db";
import { addMark, deleteIncoming, applyMarks, listIncoming, listMarks, moveToShoot, removeMark, sortByNameCards } from "../domain/incoming.js";
import { serviceContext } from "./crm.js";
import { parse } from "../validate.js";

/** The Incoming screen: camera files uploaded over SFTP, waiting to be sorted into shoots. */
export async function incomingRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);

  app.get("/", async (req) => listIncoming(serviceContext(app, req)));

  app.post("/move", async (req, reply) => {
    const body = parse(z.object({ shootId: z.string().min(1, "Choose a shoot."), paths: z.array(z.string().min(1)).min(1, "Choose at least one photo.").max(2000) }), req.body ?? {}, reply);
    if (!body) return;
    return moveToShoot(serviceContext(app, req), body.shootId, body.paths);
  });

  /** Deletes the photos the screen listed (a selection, or a whole folder's worth). They wait 7 days in a hidden trash. */
  app.post("/delete", async (req, reply) => {
    const body = parse(z.object({ paths: z.array(z.string().min(1)).min(1, "Choose at least one photo.").max(10000) }), req.body ?? {}, reply);
    if (!body) return;
    const result = deleteIncoming(serviceContext(app, req), body.paths);
    if (result.deleted) app.ctx.db.insert(tables.auditLog).values({ userId: req.user!.id, action: "incoming.deleted", detail: { photos: result.deleted, bytes: result.bytes, folders: [...new Set(body.paths.map((p) => p.split("/").slice(0, -1).join("/")))].slice(0, 20) }, ip: app.ctx.ip(req) }).run();
    return result;
  });

  /** Splits one group day's frames into people, using the frames that show each person's name. */
  app.post("/sort", async (req, reply) => {
    const body = parse(
      z.object({
        parentId: z.string().min(1, "Choose the group day."),
        paths: z.array(z.string().min(1)).min(1, "Choose at least one photo.").max(5000),
        cards: z.array(z.object({ childId: z.string().nullish(), path: z.string().min(1), name: z.string().trim().max(200), email: z.string().trim().max(200).nullish() })).min(1, "Mark at least one name card.").max(500),
      }),
      req.body ?? {},
      reply,
    );
    if (!body) return;
    return sortByNameCards(serviceContext(app, req), body.parentId, body);
  });

  // Name cards flagged from the live view while shooting a group day.
  app.get<{ Params: { id: string } }>("/days/:id/marks", async (req) => ({ marks: listMarks(serviceContext(app, req), req.params.id) }));
  app.post<{ Params: { id: string } }>("/days/:id/marks", async (req, reply) => {
    const body = parse(z.object({ path: z.string().min(1), name: z.string().trim().min(1, "Add a name.").max(200), email: z.string().trim().max(200).nullish(), childId: z.string().nullish() }), req.body ?? {}, reply);
    if (!body) return;
    return { marks: addMark(serviceContext(app, req), req.params.id, body) };
  });
  app.delete<{ Params: { id: string }; Querystring: { path?: string } }>("/days/:id/marks", async (req, reply) => {
    if (!req.query.path) return reply.code(400).send({ error: "invalid", message: "Say which photo." });
    return { marks: removeMark(serviceContext(app, req), req.params.id, req.query.path) };
  });
  app.post<{ Params: { id: string } }>("/days/:id/apply", async (req) => applyMarks(serviceContext(app, req), req.params.id));
}
