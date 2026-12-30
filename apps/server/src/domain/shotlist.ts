import { and, asc, eq, inArray } from "drizzle-orm";
import { tables } from "@openportrait/db";
import { DomainError, newId, notFound, type ServiceContext } from "./context.js";

const { shoot, shotNode, shotGroupPerson, shotPhoto } = tables;

export type ShotKind = "people_group" | "person" | "location" | "spot" | "shot_group" | "pose";

/** Which kind of parent each kind may sit under. `null` means the top of the list. */
const PARENT: Record<ShotKind, ShotKind | null> = {
  people_group: null,
  person: "people_group",
  location: null,
  spot: "location",
  shot_group: "spot",
  pose: "shot_group",
};

const LABEL: Record<ShotKind, string> = {
  people_group: "group of people",
  person: "person",
  location: "location",
  spot: "spot",
  shot_group: "shot group",
  pose: "pose",
};

const MAX_NODES = 600;

export interface ShotNodeInput {
  kind: ShotKind;
  parentId?: string | null;
  name: string;
  age?: string | null;
  note?: string | null;
  contactId?: string | null;
}

export interface ShotNodeView {
  id: string;
  kind: ShotKind;
  parentId: string | null;
  name: string;
  age: string | null;
  note: string | null;
  photoId: string | null;
  contactId: string | null;
  done: boolean;
  position: number;
  /** For a shot group: the people in it. */
  personIds: string[];
}

function shootExists(ctx: ServiceContext, shootId: string) {
  if (!ctx.db.select({ id: shoot.id }).from(shoot).where(eq(shoot.id, shootId)).get()) throw notFound("Shoot");
}

function nodeOf(ctx: ServiceContext, shootId: string, id: string) {
  const row = ctx.db.select().from(shotNode).where(eq(shotNode.id, id)).get();
  if (!row || row.shootId !== shootId) throw notFound("That item");
  return row;
}

function text(v: string | null | undefined, max: number) {
  return v?.trim().slice(0, max) || null;
}

export function listShotList(ctx: ServiceContext, shootId: string): ShotNodeView[] {
  shootExists(ctx, shootId);
  const rows = ctx.db.select().from(shotNode).where(eq(shotNode.shootId, shootId)).orderBy(asc(shotNode.position), asc(shotNode.createdAt)).all();
  const groupIds = rows.filter((r) => r.kind === "shot_group").map((r) => r.id);
  const links = groupIds.length ? ctx.db.select().from(shotGroupPerson).where(inArray(shotGroupPerson.groupId, groupIds)).all() : [];
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    parentId: r.parentId,
    name: r.name,
    age: r.age,
    note: r.note,
    photoId: r.photoId,
    contactId: r.contactId,
    done: r.done,
    position: r.position,
    personIds: links.filter((l) => l.groupId === r.id).map((l) => l.personId),
  }));
}

function checkParent(ctx: ServiceContext, shootId: string, kind: ShotKind, parentId: string | null) {
  const need = PARENT[kind];
  if (need === null) {
    if (parentId) throw new DomainError("invalid", `A ${LABEL[kind]} sits at the top of the list.`);
    return;
  }
  if (!parentId) throw new DomainError("invalid", `Choose where this ${LABEL[kind]} goes.`);
  const parent = nodeOf(ctx, shootId, parentId);
  if (parent.kind !== need) throw new DomainError("invalid", `A ${LABEL[kind]} goes inside a ${LABEL[need]}.`);
}

/** Nodes that share a list: same parent, and at the top level, the same kind of list (people vs locations). */
function sameList(s: { parentId: string | null; kind: ShotKind }, kind: ShotKind, parentId: string | null) {
  return s.parentId === parentId && (parentId !== null || (kind === "people_group") === (s.kind === "people_group"));
}

function nextPosition(ctx: ServiceContext, shootId: string, kind: ShotKind, parentId: string | null) {
  const siblings = ctx.db.select({ position: shotNode.position, parentId: shotNode.parentId, kind: shotNode.kind }).from(shotNode).where(eq(shotNode.shootId, shootId)).all().filter((s) => sameList(s, kind, parentId));
  return siblings.length ? Math.max(...siblings.map((s) => s.position)) + 1 : 0;
}

function checkContact(ctx: ServiceContext, contactId: string | null | undefined) {
  if (!contactId) return null;
  if (!ctx.db.select({ id: tables.contact.id }).from(tables.contact).where(eq(tables.contact.id, contactId)).get()) throw notFound("Contact");
  return contactId;
}

export function addShotNode(ctx: ServiceContext, shootId: string, input: ShotNodeInput): ShotNodeView {
  shootExists(ctx, shootId);
  if (!PARENT.hasOwnProperty(input.kind)) throw new DomainError("invalid", "That kind of item isn't part of a shot list.");
  const count = ctx.db.select({ id: shotNode.id }).from(shotNode).where(eq(shotNode.shootId, shootId)).all().length;
  if (count >= MAX_NODES) throw new DomainError("invalid", `A shot list can have up to ${MAX_NODES} items.`);
  const parentId = input.parentId ?? null;
  checkParent(ctx, shootId, input.kind, parentId);
  const name = text(input.name, 160);
  if (!name) throw new DomainError("invalid", `Give the ${LABEL[input.kind]} a name.`);
  const id = newId();
  ctx.db
    .insert(shotNode)
    .values({
      id,
      shootId,
      parentId,
      kind: input.kind,
      name,
      age: input.kind === "person" ? text(input.age, 40) : null,
      note: text(input.note, 2000),
      contactId: input.kind === "person" ? checkContact(ctx, input.contactId) : null,
      position: nextPosition(ctx, shootId, input.kind, parentId),
    })
    .run();
  return listShotList(ctx, shootId).find((n) => n.id === id)!;
}

export interface ShotNodePatch {
  name?: string;
  age?: string | null;
  note?: string | null;
  done?: boolean;
  contactId?: string | null;
  photoId?: string | null;
  personIds?: string[];
}

export function updateShotNode(ctx: ServiceContext, shootId: string, id: string, patch: ShotNodePatch): ShotNodeView {
  const row = nodeOf(ctx, shootId, id);
  const set: Partial<typeof shotNode.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = text(patch.name, 160);
    if (!name) throw new DomainError("invalid", `Give the ${LABEL[row.kind]} a name.`);
    set.name = name;
  }
  if (patch.age !== undefined && row.kind === "person") set.age = text(patch.age, 40);
  if (patch.note !== undefined) set.note = text(patch.note, 2000);
  if (patch.done !== undefined) {
    if (row.kind !== "pose") throw new DomainError("invalid", "Only a pose can be ticked off.");
    set.done = patch.done;
  }
  if (patch.contactId !== undefined) {
    if (row.kind !== "person") throw new DomainError("invalid", "Only a person can be linked to a contact.");
    set.contactId = checkContact(ctx, patch.contactId);
  }
  if (patch.photoId !== undefined) {
    if (patch.photoId !== null) {
      const photo = ctx.db.select({ shootId: shotPhoto.shootId }).from(shotPhoto).where(eq(shotPhoto.id, patch.photoId)).get();
      if (!photo || photo.shootId !== shootId) throw notFound("Photo");
    }
    set.photoId = patch.photoId;
  }
  if (Object.keys(set).length) ctx.db.update(shotNode).set(set).where(eq(shotNode.id, id)).run();
  if (patch.personIds !== undefined) {
    if (row.kind !== "shot_group") throw new DomainError("invalid", "Only a shot group has people in it.");
    const wanted = [...new Set(patch.personIds)];
    const found = wanted.length ? ctx.db.select({ id: shotNode.id, kind: shotNode.kind }).from(shotNode).where(and(eq(shotNode.shootId, shootId), inArray(shotNode.id, wanted))).all() : [];
    if (found.length !== wanted.length || found.some((f) => f.kind !== "person")) throw new DomainError("invalid", "Choose people from this shoot's list.");
    ctx.db.delete(shotGroupPerson).where(eq(shotGroupPerson.groupId, id)).run();
    for (const personId of wanted) ctx.db.insert(shotGroupPerson).values({ groupId: id, personId }).run();
  }
  return listShotList(ctx, shootId).find((n) => n.id === id)!;
}

/** Remove a node and everything inside it. */
export function removeShotNode(ctx: ServiceContext, shootId: string, id: string) {
  nodeOf(ctx, shootId, id);
  const all = ctx.db.select({ id: shotNode.id, parentId: shotNode.parentId }).from(shotNode).where(eq(shotNode.shootId, shootId)).all();
  const doomed = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of all) if (n.parentId && doomed.has(n.parentId) && !doomed.has(n.id)) (doomed.add(n.id), (grew = true));
  }
  // Foreign keys cascade the group/person links; photos that nothing uses any more are dropped below.
  ctx.db.delete(shotNode).where(inArray(shotNode.id, [...doomed])).run();
  dropOrphanPhotos(ctx, shootId);
  return { ok: true };
}

/**
 * Put a node at `index` among its siblings, optionally under a new parent of the right kind.
 * Positions are renumbered so the order is always 0..n-1.
 */
export function moveShotNode(ctx: ServiceContext, shootId: string, id: string, to: { parentId?: string | null; index: number }) {
  const row = nodeOf(ctx, shootId, id);
  const parentId = to.parentId === undefined ? row.parentId : to.parentId;
  if (parentId === id) throw new DomainError("invalid", "An item can't go inside itself.");
  checkParent(ctx, shootId, row.kind, parentId);
  const siblings = ctx.db
    .select()
    .from(shotNode)
    .where(eq(shotNode.shootId, shootId))
    .orderBy(asc(shotNode.position), asc(shotNode.createdAt))
    .all()
    .filter((s) => s.id !== id && sameList(s, row.kind, parentId));
  const index = Math.max(0, Math.min(siblings.length, Math.trunc(to.index)));
  siblings.splice(index, 0, row);
  siblings.forEach((s, i) => {
    const set: Partial<typeof shotNode.$inferInsert> = { position: i };
    if (s.id === id) set.parentId = parentId;
    ctx.db.update(shotNode).set(set).where(eq(shotNode.id, s.id)).run();
  });
  // A person moved to another people group stays ticked in the shot groups that use them; that is intended.
  return listShotList(ctx, shootId);
}

export function dropOrphanPhotos(ctx: ServiceContext, shootId: string) {
  const used = new Set(ctx.db.select({ p: shotNode.photoId }).from(shotNode).where(eq(shotNode.shootId, shootId)).all().map((r) => r.p));
  for (const p of ctx.db.select({ id: shotPhoto.id }).from(shotPhoto).where(eq(shotPhoto.shootId, shootId)).all()) {
    if (!used.has(p.id)) ctx.db.delete(shotPhoto).where(eq(shotPhoto.id, p.id)).run();
  }
}

export function savePhoto(ctx: ServiceContext, shootId: string, jpeg: Buffer) {
  shootExists(ctx, shootId);
  const id = newId();
  ctx.db.insert(shotPhoto).values({ id, shootId, mime: "image/jpeg", data: jpeg }).run();
  return id;
}

export function getPhoto(ctx: ServiceContext, shootId: string, photoId: string) {
  const row = ctx.db.select().from(shotPhoto).where(eq(shotPhoto.id, photoId)).get();
  if (!row || row.shootId !== shootId) throw notFound("Photo");
  return row;
}
