import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { requireOwner } from "../auth.js";
import { gmailAuthUrl, gmailExchange } from "../google/gmail.js";

const KEYS = ["gmail.refreshToken", "gmail.email", "gmail.needsReconnect", "gmail.lastError", "gmail.oauthState"] as const;

/** Connect a Gmail account for sending studio email. The Google client ID and secret are saved under Settings > Calendar's route (PUT /api/studio/google/client). */
export async function gmailRoutes(app: FastifyInstance) {
  const { settings } = app.ctx;
  app.addHook("preHandler", requireOwner);
  const redirectUri = () => `${app.ctx.publicUrl().replace(/\/+$/, "")}/api/studio/gmail/callback`;
  const fail = (reply: { code(n: number): { send(b: unknown): unknown } }, status: number, message: string) => reply.code(status).send({ error: "gmail", message });

  app.get("/", async () => ({
    connected: !!settings.get("gmail.refreshToken"),
    email: settings.get("gmail.email") ?? "",
    needsReconnect: !!settings.get("gmail.needsReconnect"),
    lastError: settings.get("gmail.lastError") ?? "",
    clientId: settings.get("google.clientId") ?? "",
    hasSecret: !!settings.get("google.clientSecret"),
    redirectUri: redirectUri(),
    hasPublicUrl: !!app.ctx.publicUrl(),
  }));

  app.post("/connect", async (_req, reply) => {
    const clientId = settings.get("google.clientId");
    const clientSecret = settings.get("google.clientSecret");
    if (!clientId || !clientSecret) return fail(reply, 400, "Save your Google client ID and secret first.");
    if (!app.ctx.publicUrl()) return fail(reply, 400, "Set your public address in Settings > Internet access first. Google needs it to send you back here.");
    const state = crypto.randomBytes(24).toString("base64url");
    settings.set("gmail.oauthState", `${state}.${Date.now()}`);
    return { url: gmailAuthUrl({ clientId, clientSecret }, redirectUri(), state) };
  });

  // Google sends the browser back here. The signed-in owner's cookie identifies who is connecting.
  app.get("/callback", async (req, reply) => {
    const back = (q: string) => reply.redirect(`/studio/settings/email?${q}`);
    const err = (m: string) => back("gmail_error=" + encodeURIComponent(m));
    const q = req.query as { code?: string; state?: string; error?: string; scope?: string };
    const [saved, at] = (settings.get("gmail.oauthState") ?? "").split(".");
    settings.delete("gmail.oauthState");
    if (q.error) return err(q.error === "access_denied" ? "You chose not to allow access." : q.error);
    const fresh = Number(at) > Date.now() - 15 * 60_000;
    const a = Buffer.from(q.state ?? "");
    const b = Buffer.from(saved ?? "");
    if (!q.code || !fresh || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return err("That sign-in link expired. Try connecting again.");
    // Google lets people untick individual permissions. Without the send permission the connection would look fine and fail later.
    if (!(q.scope ?? "").split(" ").includes("https://www.googleapis.com/auth/gmail.send")) return err("Gmail wasn't given permission to send email. Connect again and leave the \"send email\" box ticked.");
    const clientId = settings.get("google.clientId");
    const clientSecret = settings.get("google.clientSecret");
    if (!clientId || !clientSecret) return err("Save your client ID and secret first.");
    try {
      const { refreshToken, email } = await gmailExchange({ clientId, clientSecret }, redirectUri(), q.code);
      if (!email) return err("Google didn't say which account this is. Connect again.");
      settings.set("gmail.refreshToken", refreshToken);
      settings.set("gmail.email", email);
      settings.delete("gmail.needsReconnect");
      settings.delete("gmail.lastError");
    } catch (e) {
      return err(e instanceof Error ? e.message : "Google sign-in failed.");
    }
    return back("gmail=connected");
  });

  app.delete("/", async () => {
    for (const k of KEYS) settings.delete(k);
    return { ok: true };
  });
}
