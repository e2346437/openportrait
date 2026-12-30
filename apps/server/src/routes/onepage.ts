import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireUser } from "../auth.js";
import * as onepage from "../domain/onepage.js";
import { parse } from "../validate.js";
import { serviceContext } from "./crm.js";

const Side = z.object({ on: z.boolean().optional(), regenerate: z.boolean().optional(), sections: z.array(z.string().max(40)).max(20).optional() });

/** Staff choices for a shoot's One Page: switch each link on or off, make a new address, pick the sections. */
export async function onePageRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireUser);
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  app.get("/shoots/:id/one-page", async (req) => onepage.getSettings(serviceContext(app, req), id(req)));
  app.put("/shoots/:id/one-page/:audience", async (req, reply) => {
    const audience = (req.params as { audience: string }).audience;
    if (audience !== "client" && audience !== "team") return reply.code(404).send({ error: "not_found", message: "Choose the client link or the team link." });
    const b = parse(Side, req.body, reply);
    if (!b) return;
    return onepage.updateSettings(serviceContext(app, req), id(req), audience, b);
  });
}
