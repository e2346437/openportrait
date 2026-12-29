import type { FastifyInstance } from "fastify";

/**
 * Retired: /api/day/:token used to be a separate organisation page with its own link, password and end date. People's galleries
 * now show as subgalleries on the day's own gallery page, under that gallery's password and end date. Every old link answers
 * the same way, whatever the token, so the response tells a visitor nothing about whether the link was ever real.
 */
export async function masterRoutes(app: FastifyInstance) {
  app.get("/:token", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (_req, reply) => {
    return reply
      .code(410)
      .header("Cache-Control", "private, no-store")
      .header("X-Robots-Tag", "noindex, nofollow")
      .send({ error: "moved", message: "This page has moved. Ask your photographer for the gallery link." });
  });
}
