import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireOwner, requireUser } from "../auth.js";
import * as households from "../domain/households.js";
import * as tidy from "../domain/tidy.js";
import { parse } from "../validate.js";
import { serviceContext } from "./crm.js";

/** Households: people who share a home or a company, so their details and history sit together. */
export async function householdRoutes(app: FastifyInstance) {
  const ctx = (req: Parameters<typeof serviceContext>[1]) => serviceContext(app, req);
  app.addHook("preHandler", requireUser);
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;

  const Fields = {
    email: z.string().trim().max(254).nullish(),
    phone: z.string().trim().max(60).nullish(),
    addressLine1: z.string().trim().max(200).nullish(),
    addressLine2: z.string().trim().max(200).nullish(),
    city: z.string().trim().max(120).nullish(),
    region: z.string().trim().max(120).nullish(),
    postalCode: z.string().trim().max(40).nullish(),
    country: z.string().trim().max(80).nullish(),
    notes: z.string().trim().max(4000).nullish(),
  };
  // Tidy companies: suggestions are read-only; changes apply only to what the owner approved.
  app.get("/households/tidy", { preHandler: requireOwner }, async (req) => tidy.tidySuggestions(ctx(req)));
  app.post("/households/tidy", { preHandler: requireOwner }, async (req, reply) => {
    const b = parse(
      z.object({
        actions: z
          .array(
            z.discriminatedUnion("type", [
              z.object({ type: z.literal("group"), name: z.string().max(120), contactIds: z.array(z.string()).min(1).max(500) }),
              z.object({ type: z.literal("misnamed"), name: z.string().max(120), contactId: z.string() }),
            ]),
          )
          .max(200),
      }),
      req.body,
      reply,
    );
    if (!b) return;
    return tidy.applyTidy(ctx(req), b.actions);
  });
  app.get("/households/overview", async (req) => {
    const q = (req.query ?? {}) as { q?: string; kind?: string; limit?: string };
    return households.listOrganisations(ctx(req), { q: q.q, kind: q.kind === "company" || q.kind === "family" ? q.kind : undefined, limit: q.limit ? Number(q.limit) || undefined : undefined });
  });
  app.get("/households", async (req) => {
    const q = req.query as { q?: string; kind?: string };
    return { items: households.searchHouseholds(ctx(req), q.q ?? "", q.kind === "company" || q.kind === "family" ? q.kind : undefined) };
  });
  app.post("/households", async (req, reply) => {
    const b = parse(z.object({ name: z.string().max(120), kind: z.enum(["family", "company"]).optional(), ...Fields }), req.body, reply);
    if (!b) return;
    return reply.code(201).send(households.createHousehold(ctx(req), b));
  });
  app.put("/households/:id/members/:contactId", async (req) => households.addToHousehold(ctx(req), (req.params as { contactId: string }).contactId, id(req)));
  app.get("/households/:id", async (req) => households.getHousehold(ctx(req), id(req)));
  app.patch("/households/:id", async (req, reply) => {
    const b = parse(z.object({ name: z.string().max(120).optional(), kind: z.enum(["family", "company"]).optional(), ...Fields }), req.body, reply);
    if (!b) return;
    return households.updateHousehold(ctx(req), id(req), b);
  });
  app.put("/contacts/:id/household", async (req, reply) => {
    const b = parse(z.object({ withContactId: z.string().min(1) }), req.body, reply);
    if (!b) return;
    return households.joinHouseholdOf(ctx(req), id(req), b.withContactId);
  });
  app.delete("/contacts/:id/household", async (req) => households.leaveHousehold(ctx(req), id(req)));
}
