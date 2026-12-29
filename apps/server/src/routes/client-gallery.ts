import { requestIsHttps } from "../client-ip.js";
import fs from "node:fs";
import path from "node:path";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { tables } from "@openportrait/db";
import { derivativePath, renderVariant, VARIANTS, webQualityOf } from "../galleries/derivatives.js";
import { ensureProtected, layoutSeed, protectedPath, pruneProtected } from "../galleries/proofing.js";
import { newId } from "../galleries/files.js";
import { allowanceFor, limitMessage } from "../galleries/limits.js";
import { designOf, downloadState, loadSetsAndPhotos, photoJson, previewUrl, proofingFor, proofMarkFor, watermarkInput } from "../galleries/present.js";
import { verifyPassword } from "../auth.js";
import { planZip, singleDownloadName, splitParts, streamZip, zipFilename, type Scope } from "../galleries/zip.js";
import { email, parse } from "../validate.js";
import { notifyFavorites } from "../galleries/mail.js";
import { composeEmail, emailConfigured, queueEmail } from "../domain/email.js";
import crypto from "node:crypto";
import type { Readable } from "node:stream";

const { shoot, gallery, gallerySet, photo, favoriteList, favoriteSelection, favoriteItem, galleryView, galleryVisitor, downloadEvent } = tables;

export const CLIENT_COOKIE = "op_client";
const CLIENT_COOKIE_DAYS = 365;

type Gallery = typeof tables.gallery.$inferSelect;

/**
 * Public client gallery API: /api/g/:slug. Anyone with the private link can view; an email is
 * asked for only at the first favorite or download (docs/GALLERIES.md section 6.1).
 */
export async function clientGalleryRoutes(app: FastifyInstance) {
  const { db, secrets, settings, config } = app.ctx;

  /** The studio logo, if one was uploaded; the version in the URL lets browsers cache it. */
  const studioLogo = () => {
    const v = settings.get("studio.logoVersion");
    return v ? `/api/branding/logo?v=${v}` : null;
  };

  const clientEmail = (req: FastifyRequest): string | null => {
    const raw = req.cookies[CLIENT_COOKIE];
    if (!raw) return null;
    const [encoded, sig] = raw.split(".");
    if (!encoded || !sig) return null;
    const value = Buffer.from(encoded, "base64url").toString("utf8");
    return secrets.verify("client", value, sig) ? value : null;
  };

  /** The cookie that remembers a visitor entered this gallery's password. It stops working when the password changes. */
  const passCookie = (g: Gallery) => `op_gp_${g.id}`;
  const passToken = (g: Gallery) => secrets.sign("gallery-password", `${g.id}:${g.passwordHash ?? ""}`);

  /**
   * A person's gallery opened from the day's gallery page: `/g/<person's gallery id>?via=<day gallery slug>`. The person's own
   * link is never sent to the visitor; the id in the page works only together with `via`. It resolves only while the day's
   * gallery is live and unexpired, the day has Subgalleries on, and the person is included and published. Then the day's
   * gallery decides password and end date; the person's own password and end date are not used, and their watermark and
   * download lock still are. Anything else is a plain not-found.
   */
  const viaOf = new WeakMap<object, Gallery>();
  const viaParent = (req: FastifyRequest, _g?: Gallery): Gallery | null => viaOf.get(req) ?? null;

  /** The people on the day this gallery belongs to who may show as folders: day switched on, person included, gallery published. */
  const subgalleryKids = (parent: Gallery) => {
    const day = db.select().from(shoot).where(and(eq(shoot.folderPath, parent.shootFolder), eq(shoot.kind, "group_day"), eq(shoot.subgalleries, true))).get();
    if (!day) return [];
    const kids = db.select({ subject: shoot.subject, folderPath: shoot.folderPath }).from(shoot).where(and(eq(shoot.parentId, day.id), eq(shoot.showOnMaster, true))).all();
    const folders = kids.map((k) => k.folderPath).filter((f): f is string => !!f);
    if (!folders.length) return [];
    const galleries = db.select().from(gallery).where(and(eq(gallery.status, "live"), inArray(gallery.shootFolder, folders))).all();
    return kids
      .map((k) => ({ name: k.subject, g: galleries.find((x) => x.shootFolder === k.folderPath) }))
      .filter((x): x is { name: string; g: Gallery } => !!x.g && x.g.id !== parent.id)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  };

  /** What a visitor still has to do before seeing photos. Staff previewing skip it. */
  const gateFor = (req: FastifyRequest, g: Gallery, who: string | null) => {
    if (req.user) return null;
    const parent = viaParent(req);
    if (parent) g = parent;
    const password = g.accessMode === "password" && !!g.passwordHash && req.cookies[passCookie(g)] !== passToken(g);
    const register = g.registration !== "none" && !who ? g.registration : null;
    return password || register ? { password, register } : null;
  };

  // Guessing gallery links: each visitor address gets a handful of misses a minute, then 429 (SEC-005).
  const misses = new Map<string, { n: number; resetAt: number }>();
  const MISS_LIMIT = 20;
  const tooManyMisses = (ip: string): number => {
    const now = Date.now();
    if (misses.size > 5000) for (const [k, v] of misses) if (v.resetAt < now) misses.delete(k);
    const m = misses.get(ip);
    return m && m.resetAt > now && m.n >= MISS_LIMIT ? Math.ceil((m.resetAt - now) / 1000) : 0;
  };
  const recordMiss = (ip: string) => {
    const now = Date.now();
    const m = misses.get(ip);
    if (!m || m.resetAt < now) misses.set(ip, { n: 1, resetAt: now + 60_000 });
    else m.n += 1;
  };

  /** Finds a gallery a visitor may see: live and not expired, or any gallery for signed-in staff (preview). */
  const load = (req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply): Gallery | null => {
    const ip = app.ctx.ip(req);
    const wait = req.user ? 0 : tooManyMisses(ip);
    if (wait) {
      void reply.code(429).header("retry-after", String(wait)).send({ error: "rate_limited", message: "Too many tries. Wait a minute and check the link." });
      return null;
    }
    const via = (req.query as { via?: unknown } | undefined)?.via;
    if (via !== undefined) {
      const parent = typeof via === "string" && via.length <= 120 ? db.select().from(gallery).where(eq(gallery.slug, via.toLowerCase())).get() : undefined;
      const hit = parent && parent.status === "live" && !(parent.expiresAt && parent.expiresAt.getTime() < Date.now()) ? subgalleryKids(parent).find((k) => k.g.id === req.params.slug) : undefined;
      if (!parent || !hit) {
        recordMiss(ip);
        void reply.code(404).send({ error: "not_found", message: "This gallery isn't available. Check the link, or ask your photographer for a new one." });
        return null;
      }
      viaOf.set(req, parent);
      return hit.g;
    }
    const g = db.select().from(gallery).where(eq(gallery.slug, req.params.slug.toLowerCase())).get();
    if (!g || (g.status !== "live" && !req.user)) {
      recordMiss(ip);
      void reply.code(404).send({ error: "not_found", message: "This gallery isn't available. Check the link, or ask your photographer for a new one." });
      return null;
    }
    if (g.expiresAt && g.expiresAt.getTime() < Date.now() && !req.user) {
      void reply.code(410).send({ error: "expired", message: "This gallery has expired. Ask your photographer if you need it back." });
      return null;
    }
    return g;
  };

  const me = (g: Gallery, who: string | null) => {
    if (!who) return { email: null, selections: [] };
    const lists = db.select({ id: favoriteList.id }).from(favoriteList).where(eq(favoriteList.galleryId, g.id)).all();
    if (!lists.length) return { email: who, selections: [] };
    const sels = db
      .select()
      .from(favoriteSelection)
      .where(and(eq(favoriteSelection.clientEmail, who), inArray(favoriteSelection.listId, lists.map((l) => l.id))))
      .all();
    const items = sels.length ? db.select().from(favoriteItem).where(inArray(favoriteItem.selectionId, sels.map((s) => s.id))).all() : [];
    return {
      email: who,
      selections: sels.map((s) => {
        const mine = items.filter((i) => i.selectionId === s.id);
        return { listId: s.listId, submittedAt: s.submittedAt?.getTime() ?? null, photoIds: mine.map((i) => i.photoId), notes: Object.fromEntries(mine.filter((i) => i.note).map((i) => [i.photoId, i.note])) };
      }),
    };
  };

  /** One folder on the day's gallery: a person's name, photo count and cover, with that person's own watermark rules. */
  const subgalleryTile = ({ name, g }: { name: string; g: Gallery }) => {
    const { sets, photos } = loadSetsAndPhotos(db, g.id);
    const shown = new Set(sets.filter((x) => !x.hidden).map((x) => x.id));
    const ready = photos.filter((p) => p.state === "ready" && !p.hidden && shown.has(p.setId));
    const policy = proofingFor(settings, g);
    const wm = watermarkInput(settings, config.configDir);
    const cover = ready.find((p) => p.id === g.coverPhotoId) ?? ready[0] ?? null;
    const mark = cover ? proofMarkFor(policy, wm, g, sets.find((x) => x.id === cover.setId) ?? null) : null;
    return {
      id: g.id,
      name,
      count: ready.length,
      cover: cover ? { id: cover.id, thumb: previewUrl(secrets, cover, "thumb", mark), preview: previewUrl(secrets, cover, "preview", mark), placeholder: cover.placeholder, width: cover.width, height: cover.height } : null,
      coverFocalX: g.coverFocalX,
      coverFocalY: g.coverFocalY,
    };
  };

  app.get<{ Params: { slug: string } }>("/:slug", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const who = clientEmail(req);
    const { sets, photos } = loadSetsAndPhotos(db, g.id);
    const visibleSets = sets.filter((s) => !s.hidden);
    const setIds = new Set(visibleSets.map((s) => s.id));
    const visible = photos.filter((p) => p.state === "ready" && !p.hidden && setIds.has(p.setId));
    const byId = new Map(visible.map((p) => [p.id, p]));
    // Previews of photos still waiting on payment carry the studio's watermark; paying removes it with no extra step.
    const policy = proofingFor(settings, g);
    const wm = watermarkInput(settings, config.configDir);
    const markFor = (p: (typeof visible)[number]) => proofMarkFor(policy, wm, g, sets.find((s) => s.id === p.setId) ?? null);
    const coverOf = (id: string | null, fallback?: (typeof visible)[number]) => {
      const p = (id && byId.get(id)) || fallback;
      return p ? { id: p.id, thumb: previewUrl(secrets, p, "thumb", markFor(p)), preview: previewUrl(secrets, p, "preview", markFor(p)), placeholder: p.placeholder, width: p.width, height: p.height } : null;
    };

    if (!req.user) {
      const ipHash = secrets.sign("view", app.ctx.ip(req));
      const recent = db
        .select({ id: galleryView.id })
        .from(galleryView)
        .where(and(eq(galleryView.galleryId, g.id), eq(galleryView.ipHash, ipHash), gt(galleryView.createdAt, new Date(Date.now() - 30 * 60_000))))
        .get();
      if (!recent) db.insert(galleryView).values({ galleryId: g.id, clientEmail: who, ipHash }).run();
    }

    const lists = db.select().from(favoriteList).where(eq(favoriteList.galleryId, g.id)).all();
    reply.header("Cache-Control", "private, no-store");
    const gate = gateFor(req, g, who);
    const parentOf = viaParent(req);
    if (gate) {
      // Nothing about the photos is sent until the visitor gets through. A password hides even the cover.
      return {
        studio: { name: settings.get("studio.name") ?? "", email: settings.get("studio.email") ?? "", logo: studioLogo() },
        gate,
        gallery: { title: g.title, slug: parentOf ? g.id : g.slug, preview: false, design: designOf(g), cover: gate.password ? null : coverOf(g.coverPhotoId, visible[0]), coverFocalX: g.coverFocalX, coverFocalY: g.coverFocalY, welcomeMessage: null, date: null },
        sets: [],
        photos: [],
        subgalleries: [],
        parent: null,
        lists: [],
        me: { email: null, selections: [] },
      };
    }
    return {
      studio: { name: settings.get("studio.name") ?? "", email: settings.get("studio.email") ?? "", logo: studioLogo() },
      gallery: {
        title: g.title,
        welcomeMessage: g.welcomeMessage,
        slug: parentOf ? g.id : g.slug,
        preview: g.status !== "live",
        /** Only signed-in staff get this: it switches on the Delete button when you're looking through the gallery with a client. */
        staffId: req.user ? g.id : null,
        design: designOf(g),
        cover: coverOf(g.coverPhotoId, visible[0]),
        coverFocalX: g.coverFocalX,
        coverFocalY: g.coverFocalY,
        downloadSize: g.downloadSize,
        downloadLock: g.downloadLock,
        downloadLimited: g.downloadMaxTimes !== null || g.downloadMaxFiles !== null,
        unlocked: !!g.unlockedAt,
        date: visible.find((p) => p.takenAt)?.takenAt?.getTime() ?? g.publishedAt?.getTime() ?? null,
      },
      sets: visibleSets
        .map((s) => ({
          id: s.id,
          name: s.name,
          count: visible.filter((p) => p.setId === s.id).length,
          cover: coverOf(s.coverPhotoId, visible.find((p) => p.setId === s.id)),
          coverFocalX: s.coverFocalX,
          coverFocalY: s.coverFocalY,
          download: downloadState(g, s),
        }))
        .filter((s) => s.count > 0),
      photos: visible.map((p) => photoJson(secrets, p, markFor(p))),
      subgalleries: parentOf ? [] : subgalleryKids(g).map(subgalleryTile).filter((t) => t.count > 0),
      parent: parentOf ? { slug: parentOf.slug, title: parentOf.title } : null,
      lists: lists.sort((a, b) => a.sort - b.sort).map((l) => ({ id: l.id, name: l.name, maxCount: l.maxCount })),
      me: me(g, who),
    };
  });

  // ---- who is the visitor? ----
  // When the studio can send email, an address must be proven before a visitor acts as it: a six-digit code, good for
  // 15 to 30 minutes, is emailed and typed back (SEC-012). Without email set up, the address is taken as typed, as before.
  const CODE_MS = 15 * 60_000;
  const codeFor = (g: Gallery, addr: string, bucket: number) =>
    (parseInt(crypto.createHash("sha256").update(secrets.sign("visitor-code", `${g.id}:${addr.toLowerCase()}:${bucket}`)).digest("hex").slice(0, 8), 16) % 1_000_000).toString().padStart(6, "0");
  const codeOk = (g: Gallery, addr: string, given: string) => {
    const now = Math.floor(Date.now() / CODE_MS);
    return [now, now - 1].some((bkt) => {
      const want = Buffer.from(codeFor(g, addr, bkt));
      const got = Buffer.from(given.replace(/\s/g, "").padStart(6, "0"));
      return want.length === got.length && crypto.timingSafeEqual(want, got);
    });
  };
  const wrong = new Map<string, { n: number; resetAt: number }>();
  const grant = (req: FastifyRequest, reply: FastifyReply, g: Gallery, addr: string, name?: string) => {
    if (name || g.registration !== "none") {
      db.insert(galleryVisitor)
        .values({ galleryId: g.id, email: addr, name: name || null })
        .onConflictDoUpdate({ target: [galleryVisitor.galleryId, galleryVisitor.email], set: name ? { name } : { email: addr } })
        .run();
    }
    const value = `${Buffer.from(addr).toString("base64url")}.${secrets.sign("client", addr)}`;
    reply.setCookie(CLIENT_COOKIE, value, { path: "/", httpOnly: true, sameSite: "lax", secure: requestIsHttps(req), maxAge: CLIENT_COOKIE_DAYS * 86_400 });
    return { me: me(g, addr) };
  };

  app.post<{ Params: { slug: string } }>("/:slug/identify", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const body = parse(z.object({ email, name: z.string().trim().max(100).optional() }), req.body, reply);
    if (!body) return;
    if (g.registration === "email_name" && !body.name) return reply.code(400).send({ error: "invalid", field: "name", message: "Enter your name." });
    if (!req.user && emailConfigured(settings)) {
      const studio = settings.get("studio.name") || "Your photographer";
      const code = codeFor(g, body.email, Math.floor(Date.now() / CODE_MS));
      const mail = composeEmail(studio, [`Your code for ${g.title} is ${code}.`, "Enter it on the gallery page to continue. It works for about 15 minutes. If you didn't ask for it, you can ignore this email."]);
      queueEmail({ db, settings }, { to: body.email, subject: `${code} is your gallery code`, text: mail.text, html: mail.html, kind: "gallery_code", galleryId: g.id });
      reply.code(202);
      return { verify: true, email: body.email };
    }
    return grant(req, reply, g, body.email, body.name);
  });

  app.post<{ Params: { slug: string } }>("/:slug/verify", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const body = parse(z.object({ email, code: z.string().min(4).max(12), name: z.string().trim().max(100).optional() }), req.body, reply);
    if (!body) return;
    const key = `${g.id}:${body.email.toLowerCase()}`;
    const now = Date.now();
    const w = wrong.get(key);
    if (w && w.resetAt > now && w.n >= 5) return reply.code(429).send({ error: "rate_limited", field: "code", message: "Too many wrong codes. Ask for a new one in a few minutes." });
    if (!codeOk(g, body.email, body.code)) {
      wrong.set(key, !w || w.resetAt < now ? { n: 1, resetAt: now + CODE_MS } : { n: w.n + 1, resetAt: w.resetAt });
      return reply.code(401).send({ error: "wrong_code", field: "code", message: "That code isn't right, or it has expired. Check your email or ask for a new one." });
    }
    wrong.delete(key);
    return grant(req, reply, g, body.email, body.name);
  });

  app.post<{ Params: { slug: string } }>("/:slug/unlock", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const body = parse(z.object({ password: z.string().min(1).max(100) }), req.body, reply);
    if (!body) return;
    const ok = g.passwordHash ? await verifyPassword(g.passwordHash, body.password) : false;
    if (!ok) return reply.code(401).send({ error: "wrong_password", field: "password", message: "That password isn't right. Check it with your photographer." });
    reply.setCookie(passCookie(g), passToken(g), { path: "/", httpOnly: true, sameSite: "lax", secure: requestIsHttps(req), maxAge: 30 * 86_400 });
    return { ok: true };
  });

  app.post<{ Params: { slug: string } }>("/:slug/forget", async (_req, reply) => {
    reply.clearCookie(CLIENT_COOKIE, { path: "/" });
    return { me: { email: null, selections: [] } };
  });

  /** Shared checks for changing a favorites list; sends the error and returns null when not allowed. */
  const selectionFor = (req: FastifyRequest<{ Params: { slug: string; listId: string } }>, reply: FastifyReply) => {
    const g = load(req, reply);
    if (!g) return null;
    const who = clientEmail(req);
    if (!who) {
      void reply.code(401).send({ error: "identify", message: "Enter your email so your favorites are saved." });
      return null;
    }
    const list = db.select().from(favoriteList).where(and(eq(favoriteList.id, req.params.listId), eq(favoriteList.galleryId, g.id))).get();
    if (!list) {
      void reply.code(404).send({ error: "not_found", message: "That favorites list no longer exists." });
      return null;
    }
    let sel = db.select().from(favoriteSelection).where(and(eq(favoriteSelection.listId, list.id), eq(favoriteSelection.clientEmail, who))).get();
    if (!sel) {
      sel = db.insert(favoriteSelection).values({ id: newId(), listId: list.id, clientEmail: who }).returning().get();
    }
    if (sel.submittedAt) {
      void reply.code(409).send({ error: "submitted", message: `You already sent “${list.name}” to the studio. Ask them to reopen it if you want to change it.` });
      return null;
    }
    return { g, who, list, sel };
  };

  const photoInGallery = (galleryId: string, photoId: string) =>
    db.select({ id: photo.id }).from(photo).where(and(eq(photo.id, photoId), eq(photo.galleryId, galleryId), eq(photo.hidden, false), eq(photo.state, "ready"))).get();

  app.put<{ Params: { slug: string; listId: string; photoId: string } }>("/:slug/lists/:listId/photos/:photoId", async (req, reply) => {
    const ctx = selectionFor(req, reply);
    if (!ctx) return;
    const body = parse(z.object({ note: z.string().trim().max(500).optional() }), req.body ?? {}, reply);
    if (!body) return;
    if (!photoInGallery(ctx.g.id, req.params.photoId)) return reply.code(404).send({ error: "not_found", message: "That photo is no longer in the gallery." });
    const exists = db.select().from(favoriteItem).where(and(eq(favoriteItem.selectionId, ctx.sel.id), eq(favoriteItem.photoId, req.params.photoId))).get();
    if (!exists) {
      const n = db.select({ id: favoriteItem.photoId }).from(favoriteItem).where(eq(favoriteItem.selectionId, ctx.sel.id)).all().length;
      if (ctx.list.maxCount && n >= ctx.list.maxCount) {
        return reply.code(409).send({ error: "full", message: `“${ctx.list.name}” holds up to ${ctx.list.maxCount} photos. Remove one to add another.` });
      }
      db.insert(favoriteItem).values({ selectionId: ctx.sel.id, photoId: req.params.photoId, note: body.note ?? "" }).run();
    } else if (body.note !== undefined) {
      db.update(favoriteItem).set({ note: body.note }).where(and(eq(favoriteItem.selectionId, ctx.sel.id), eq(favoriteItem.photoId, req.params.photoId))).run();
    }
    return { me: me(ctx.g, ctx.who) };
  });

  app.delete<{ Params: { slug: string; listId: string; photoId: string } }>("/:slug/lists/:listId/photos/:photoId", async (req, reply) => {
    const ctx = selectionFor(req, reply);
    if (!ctx) return;
    db.delete(favoriteItem).where(and(eq(favoriteItem.selectionId, ctx.sel.id), eq(favoriteItem.photoId, req.params.photoId))).run();
    return { me: me(ctx.g, ctx.who) };
  });

  app.post<{ Params: { slug: string; listId: string } }>("/:slug/lists/:listId/submit", async (req, reply) => {
    const ctx = selectionFor(req, reply);
    if (!ctx) return;
    const n = db.select({ id: favoriteItem.photoId }).from(favoriteItem).where(eq(favoriteItem.selectionId, ctx.sel.id)).all().length;
    if (n === 0) return reply.code(409).send({ error: "empty", message: "Add at least one photo before sending." });
    db.update(favoriteSelection).set({ submittedAt: new Date() }).where(eq(favoriteSelection.id, ctx.sel.id)).run();
    notifyFavorites({ db, settings, config: app.ctx.config, actorId: null, publicUrl: app.ctx.publicUrl }, ctx.g, ctx.who, ctx.list.name, n);
    return { me: me(ctx.g, ctx.who) };
  });

  /** Zips the visitor can download right now, with sizes, so the page can show "3 parts, 4.2 GB" before they click. */
  app.get<{ Params: { slug: string } }>("/:slug/downloads", async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const who = clientEmail(req);
    if (gateFor(req, g, who)) return reply.code(401).send({ error: "gate", message: "Open the gallery first." });
    reply.header("Cache-Control", "private, no-store");
    const { sets } = loadSetsAndPhotos(db, g.id);
    const describe = (key: string, name: string, scope: Scope) => {
      const { entries } = planZip(db, g, scope);
      return entries.length ? { key, name, scope: scope.kind, setId: scope.kind === "set" ? scope.setId : undefined, listId: scope.kind === "favorites" ? scope.listId : undefined, count: entries.length, bytes: entries.reduce((n, e) => n + e.bytes, 0), parts: splitParts(entries).length } : null;
    };
    const lists = who ? db.select().from(favoriteList).where(eq(favoriteList.galleryId, g.id)).all() : [];
    const visibleSets = sets.filter((s) => !s.hidden);
    const downloads = [
      describe("gallery", "Everything", { kind: "gallery" }),
      ...(visibleSets.length > 1 ? visibleSets.map((s) => describe(`set:${s.id}`, s.name, { kind: "set", setId: s.id })) : []),
      ...lists.map((l) => describe(`favorites:${l.id}`, `Your favorites${lists.length > 1 ? `: ${l.name}` : ""}`, { kind: "favorites", listId: l.id, email: who! })),
    ].filter((d): d is NonNullable<typeof d> => !!d);
    const allowance = allowanceFor(db, g, req.user ? null : who);
    return { downloads: downloads.map((d) => ({ ...d, blocked: req.user ? null : limitMessage(allowance, d.count) })), size: g.downloadSize, allowance };
  });

  /** What a client may still download, so the page can say so before a click instead of after a failed download. */
  app.get<{ Params: { slug: string } }>("/:slug/allowance", async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const who = clientEmail(req);
    if (gateFor(req, g, who)) return reply.code(401).send({ error: "gate", message: "Open the gallery first." });
    reply.header("Cache-Control", "private, no-store");
    const allowance = allowanceFor(db, g, req.user ? null : who);
    return { allowance, blocked: req.user ? null : limitMessage(allowance, 1) };
  });

  /** One zip part, streamed as it is built: nothing is stored, and a closed tab stops the work. */
  app.get<{ Params: { slug: string }; Querystring: { scope?: string; set?: string; list?: string; part?: string } }>("/:slug/zip", async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const who = clientEmail(req);
    if (gateFor(req, g, who)) return reply.code(401).send({ error: "gate", message: "Open the gallery first." });
    if (!who && !req.user) return reply.code(401).send({ error: "identify", message: "Enter your email to download." });
    const q = req.query;
    let scope: Scope;
    if (q.scope === "set" && q.set) scope = { kind: "set", setId: q.set };
    else if (q.scope === "favorites" && q.list) scope = { kind: "favorites", listId: q.list, email: who ?? "" };
    else if (q.scope === "gallery") scope = { kind: "gallery" };
    else return reply.code(400).send({ error: "invalid", message: "Choose what to download." });
    const { entries, label } = planZip(db, g, scope);
    if (!entries.length) {
      const off = g.downloadSize === "none";
      return reply.code(off ? 403 : 404).send({ error: off ? "off" : "empty", message: off ? "Downloads are turned off for this gallery." : "Nothing here can be downloaded right now. It may still be locked, or there are no photos." });
    }
    const parts = splitParts(entries);
    const part = Math.min(Math.max(Number(q.part) || 1, 1), parts.length);
    const chosen = parts[part - 1]!;
    // Checked and recorded in the same tick, so two quick requests can't both slip under the cap.
    const blocked = req.user ? null : limitMessage(allowanceFor(db, g, who), chosen.length);
    if (blocked) return reply.code(403).send({ error: "limit", message: blocked });
    // Check the files can be read before any bytes go out: once the zip starts, a failure can only cut it short.
    const missing = await app.ctx.originals.unreachable(chosen.map((e) => e.photo));
    if (missing) {
      app.log.warn({ gallery: g.id, photo: missing.photo, reason: missing.reason }, "zip refused: original unavailable");
      return reply.code(503).send({ error: "unavailable", message: "Some of these photos can't be downloaded right now. Nothing was sent. Please try again in a little while." });
    }
    db.insert(downloadEvent).values({ galleryId: g.id, photoId: null, scope: scope.kind === "gallery" ? "gallery" : scope.kind, variant: g.downloadSize === "web" ? "web" : "full", fileCount: chosen.length, clientEmail: req.user ? null : who, ip: app.ctx.ip(req) }).run();
    const name = zipFilename(label, part, parts.length);
    const archive = streamZip({ originals: app.ctx.originals, cacheDir: app.ctx.config.cacheDir, webQuality: webQualityOf(settings), gallery: g, entries: chosen, onError: (err) => app.log.warn({ err: String(err) }, "zip entry failed") });
    req.raw.on("close", () => {
      if (!reply.raw.writableEnded) archive.abort();
    });
    reply.header("Content-Type", "application/zip");
    reply.header("Content-Disposition", `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header("Cache-Control", "private, no-store");
    reply.header("X-Accel-Buffering", "no");
    return reply.send(archive);
  });

  /** One photo, as the original file or a 2048 px JPEG, depending on the gallery's download size. */
  app.get<{ Params: { slug: string; photoId: string } }>("/:slug/photos/:photoId/download", async (req, reply) => {
    const g = load(req, reply);
    if (!g) return;
    const who = clientEmail(req);
    if (gateFor(req, g, who)) return reply.code(401).send({ error: "gate", message: "Open the gallery first." });
    if (!who && !req.user) return reply.code(401).send({ error: "identify", message: "Enter your email to download." });
    const p = db.select().from(photo).where(and(eq(photo.id, req.params.photoId), eq(photo.galleryId, g.id), eq(photo.state, "ready"), eq(photo.hidden, false))).get();
    if (!p) return reply.code(404).send({ error: "not_found", message: "That photo is no longer in the gallery." });
    const set = db.select().from(gallerySet).where(eq(gallerySet.id, p.setId)).get() ?? null;
    const state = downloadState(g, set);
    if (!state.allowed) {
      return reply.code(403).send({ error: state.reason, message: state.reason === "off" ? "Downloads are turned off for this gallery." : "Downloads open once the gallery is paid for." });
    }
    const early = req.user ? null : limitMessage(allowanceFor(db, g, who), 1);
    if (early) return reply.code(403).send({ error: "limit", message: early });
    let body: Readable;
    let size: number;
    let type: string;
    let name = p.filename;
    try {
      if (g.downloadSize === "web") {
        const quality = webQualityOf(settings);
        const file = derivativePath(app.ctx.config.cacheDir, g.id, p.id, p.version, "web", quality);
        if (!fs.existsSync(file)) {
          const src = await app.ctx.originals.materialize(p);
          try {
            await renderVariant(src.file, file, "web", quality);
          } finally {
            src.cleanup();
          }
        }
        name = name.replace(/\.[^.]+$/, "") + ".jpg";
        body = fs.createReadStream(file);
        size = fs.statSync(file).size;
        type = contentType(file);
      } else {
        ({ stream: body, size } = await app.ctx.originals.open(p));
        type = contentType(p.relPath);
      }
      const others = db.select({ id: photo.id, filename: photo.filename }).from(photo).where(and(eq(photo.galleryId, g.id), eq(photo.state, "ready"), eq(photo.hidden, false))).all();
      const clashes = others.some((o) => o.id !== p.id && o.filename.toLowerCase() === p.filename.toLowerCase());
      name = singleDownloadName(name, set, clashes);
    } catch (err) {
      app.log.warn({ err: String(err), photo: p.id }, "original unavailable");
      return reply.code(503).send({ error: "unavailable", message: "That photo can't be downloaded right now. Please try again in a little while." });
    }
    const blocked = req.user ? null : limitMessage(allowanceFor(db, g, who), 1);
    if (blocked) {
      body.destroy();
      return reply.code(403).send({ error: "limit", message: blocked });
    }
    db.insert(downloadEvent).values({ galleryId: g.id, photoId: p.id, scope: "photo", fileCount: 1, variant: g.downloadSize === "web" ? "web" : "full", clientEmail: req.user ? null : who, ip: app.ctx.ip(req) }).run();
    reply.header("Content-Type", type);
    reply.header("Content-Length", size);
    reply.header("Content-Disposition", `attachment; filename="${name.replace(/["\\\r\n]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header("Cache-Control", "private, no-store");
    return reply.send(body);
  });
}

/** Signed thumbnails and previews: /media/:photoId/:version/:variant?s=... */
export async function mediaRoutes(app: FastifyInstance) {
  const { db, secrets, config, settings } = app.ctx;
  app.get<{ Params: { photoId: string; version: string; variant: string }; Querystring: { s?: string; e?: string } }>("/media/:photoId/:version/:variant", async (req, reply) => {
    const { photoId, version, variant } = req.params;
    // "thumb" or "preview", with "-pf-<fingerprint>" (or the older "-wm-") for the protected flavor.
    const m = /^(thumb|preview)(?:-(?:pf|wm)-([a-f0-9]{8}))?$/.exec(variant);
    const expires = Number(req.query.e);
    if (!m || !req.query.s || !req.query.e || !Number.isInteger(expires) || expires * 1000 < Date.now() || !secrets.verify("media", `${photoId}:${version}:${variant}:${req.query.e}`, req.query.s)) {
      return reply.code(404).send({ error: "not_found" });
    }
    const base = m[1] as "thumb" | "preview";
    const p = db.select().from(photo).where(eq(photo.id, photoId)).get();
    if (!p || String(p.version) !== version) return reply.code(404).send({ error: "not_found" });
    const g = db.select().from(gallery).where(eq(gallery.id, p.galleryId)).get();
    if (!g) return reply.code(404).send({ error: "not_found" });
    // A signed URL isn't a standing right to the photo: the gallery must still be published and unexpired, and the photo
    // not hidden. Signed-in staff keep working so previews and the admin grid are unaffected.
    if (!req.user && (g.status !== "live" || (g.expiresAt && g.expiresAt.getTime() < Date.now()) || p.hidden)) return reply.code(404).send({ error: "not_found" });
    // What the visitor may see is decided here from the gallery's state right now, never from the flavor named in the
    // URL. A clean URL issued before a lock or a policy change therefore gets the protected copy, not the clean one.
    const policy = proofingFor(settings, g);
    const wm = watermarkInput(settings, config.configDir);
    const set = db.select().from(gallerySet).where(eq(gallerySet.id, p.setId)).get() ?? null;
    const fingerprint = req.user ? (m[2] ? proofMarkFor({ ...policy, apply: "always" }, wm, g, set) : null) : proofMarkFor(policy, wm, g, set);
    let file = derivativePath(config.cacheDir, p.galleryId, p.id, p.version, base);
    try {
      if (!fs.existsSync(file)) {
        // The cache was cleared (it is safe to delete): rebuild this one on demand.
        const src = await app.ctx.originals.materialize(p);
        try {
          await renderVariant(src.file, file, base);
        } finally {
          src.cleanup();
        }
      }
      if (fingerprint) {
        const pf = protectedPath(config.cacheDir, p.galleryId, p.id, p.version, base, fingerprint);
        await ensureProtected(pf, file, wm, policy, layoutSeed((purpose, data) => secrets.sign(purpose, data), p.galleryId, p.id), base);
        pruneProtected(config.cacheDir, p.galleryId, fingerprint);
        file = pf;
      }
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
    reply.header("Content-Type", "image/webp");
    reply.header("X-Content-Type-Options", "nosniff");
    // Protected copies are never kept by shared caches or the browser: a later unlock or policy change must take effect
    // at once. Clean copies are cached only as long as the URL itself is good, and never by shared caches.
    reply.header("Cache-Control", fingerprint ? "private, no-store" : `private, max-age=${Math.max(0, Math.min(86400, Math.floor(expires - Date.now() / 1000)))}`);
    return reply.send(fs.createReadStream(file));
  });
}

function contentType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return (
    { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".tif": "image/tiff", ".tiff": "image/tiff", ".webp": "image/webp", ".avif": "image/avif", ".heic": "image/heic", ".heif": "image/heif" }[ext] ??
    "application/octet-stream"
  );
}

