import { sql } from "drizzle-orm";
import { blob, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { contact } from "./people.js";

const now = sql`(unixepoch('subsec') * 1000)`;

/** The columns of the lead board. `kind` says what reaching the stage means, so stages can be renamed freely. */
export const leadStage = sqliteTable("lead_stage", {
  id: text().primaryKey(),
  name: text().notNull(),
  position: integer().notNull(),
  kind: text({ enum: ["open", "won", "lost"] }).notNull(),
});

/** Headshot, Wedding, Lifestyle, ... Drives folder names, and later default questionnaires, contracts and auto-publish. */
export const shootType = sqliteTable("shoot_type", {
  id: text().primaryKey(),
  name: text().notNull(),
  /** The word used for `{type}` in folder names. Defaults to the name. */
  folderLabel: text().notNull(),
  /** Sends a gallery live as soon as an export finishes. Off by default. */
  autoPublish: integer({ mode: "boolean" }).notNull().default(false),
  position: integer().notNull(),
  archivedAt: integer({ mode: "timestamp_ms" }),
});

export const lead = sqliteTable(
  "lead",
  {
    id: text().primaryKey(),
    contactId: text()
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    stageId: text()
      .notNull()
      .references(() => leadStage.id),
    shootTypeId: text().references(() => shootType.id, { onDelete: "set null" }),
    /** Where this inquiry came from (contact form, booking page, referral, ...). */
    source: text(),
    /** What the client wrote. Always treat as untrusted text. */
    message: text(),
    /** The date they have in mind, if any, as YYYY-MM-DD. */
    eventDate: text(),
    lostReason: text(),
    convertedShootId: text(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
    updatedAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
    closedAt: integer({ mode: "timestamp_ms" }),
  },
  (t) => [index("lead_stage_idx").on(t.stageId, t.createdAt), index("lead_contact_idx").on(t.contactId)],
);

export const shoot = sqliteTable(
  "shoot",
  {
    id: text().primaryKey(),
    /** The people being photographed ("Jane Smith", "Emma & Liam"). Defaults to the client's name. Used in folder names. */
    subject: text().notNull(),
    shootTypeId: text()
      .notNull()
      .references(() => shootType.id),
    status: text({ enum: ["booked", "shot", "editing", "delivered", "complete", "cancelled"] })
      .notNull()
      .default("booked"),
    primaryContactId: text()
      .notNull()
      .references(() => contact.id),
    leadId: text(),
    /** The family or company this shoot is for, when it is not just one person. Billed to by name, with the primary contact as the attention line. */
    householdId: text(),
    /** Folder under the galleries share, relative to it. Stored once and never silently changed. */
    folderPath: text(),
    /** A group day (headshot block, mini-session day) is a parent; each person or family on it is a child pointing here. */
    parentId: text(),
    kind: text({ enum: ["single", "group_day"] }).notNull().default("single"),
    /** `parent`: the parent's invoice covers this child (corporate block). `self`: the child is billed on their own. */
    billTo: text({ enum: ["self", "parent"] }).notNull().default("self"),
    /** False keeps a child's gallery off the day's gallery page (the "Subgalleries" list). */
    showOnMaster: integer({ mode: "boolean" }).notNull().default(true),
    /** On a group day: show each included person's published gallery as a folder on the day's own gallery page. */
    subgalleries: integer({ mode: "boolean" }).notNull().default(false),
    /** How many people this shoot covers (a family of four is 4). Used when shared costs are split per person. */
    headcount: integer().notNull().default(1),
    notes: text(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
    updatedAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("shoot_parent_idx").on(t.parentId), index("shoot_status_idx").on(t.status), index("shoot_contact_idx").on(t.primaryContactId), index("shoot_folder_idx").on(t.folderPath)],
);

/** A dated, located part of a shoot (the ceremony, the portraits, a second location). The calendar reads these. */
export const shootEvent = sqliteTable(
  "shoot_event",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    title: text().notNull().default(""),
    startsAt: integer({ mode: "timestamp_ms" }).notNull(),
    endsAt: integer({ mode: "timestamp_ms" }).notNull(),
    allDay: integer({ mode: "boolean" }).notNull().default(false),
    location: text(),
  },
  (t) => [index("shoot_event_start_idx").on(t.startsAt), index("shoot_event_shoot_idx").on(t.shootId)],
);

/** Everyone connected to a shoot. The primary contact is on `shoot`; others (partner, planner, parent) go here. */
export const shootContact = sqliteTable(
  "shoot_contact",
  {
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    contactId: text()
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    role: text().notNull().default(""),
  },
  (t) => [primaryKey({ columns: [t.shootId, t.contactId] })],
);

/** A to-do on a shoot ("Edit the gallery", "Send the questionnaire reminder"). Due dates are plain calendar days in the studio's time zone. */
export const shootTask = sqliteTable(
  "shoot_task",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    title: text().notNull(),
    dueDate: text(),
    doneAt: integer({ mode: "timestamp_ms" }),
    position: integer().notNull().default(0),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("shoot_task_shoot_idx").on(t.shootId), index("shoot_task_due_idx").on(t.doneAt, t.dueDate)],
);

/**
 * One line of a shoot's day-of run sheet ("3:30 Golden-hour portraits at the pier").
 * `startMinutes` is the wall-clock time as minutes after midnight, in the studio's time zone.
 */
/**
 * The shareable One Page for a shoot. Two private links: one for the client, one for the team (second shooter,
 * assistant). A null token means that link is off. Each link has its own list of sections it shows.
 */
export const shootOnePage = sqliteTable(
  "shoot_one_page",
  {
    shootId: text()
      .primaryKey()
      .references(() => shoot.id, { onDelete: "cascade" }),
    clientToken: text(),
    teamToken: text(),
    /** JSON arrays of section keys. Null means the defaults in the domain code. */
    clientSections: text({ mode: "json" }).$type<string[]>(),
    teamSections: text({ mode: "json" }).$type<string[]>(),
    updatedAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [uniqueIndex("shoot_one_page_client_idx").on(t.clientToken), uniqueIndex("shoot_one_page_team_idx").on(t.teamToken)],
);

export const shootRunItem = sqliteTable(
  "shoot_run_item",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    startMinutes: integer().notNull(),
    durationMinutes: integer(),
    title: text().notNull(),
    location: text(),
    notes: text(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("shoot_run_item_shoot_idx").on(t.shootId, t.startMinutes)],
);

/** A checklist every new shoot of a type starts with. `dueDays` counts from the shoot's first date (negative is before). */
export const shootTypeTask = sqliteTable(
  "shoot_type_task",
  {
    id: text().primaryKey(),
    shootTypeId: text()
      .notNull()
      .references(() => shootType.id, { onDelete: "cascade" }),
    title: text().notNull(),
    dueDays: integer(),
    position: integer().notNull().default(0),
  },
  (t) => [index("shoot_type_task_type_idx").on(t.shootTypeId)],
);

/**
 * A frame the photographer flagged as a person's name card while shooting a group day (the whiteboard photo).
 * Kept until the day's frames are sorted, so the sorting can happen at the end or on another screen.
 */
export const subjectMark = sqliteTable(
  "subject_mark",
  {
    id: text().primaryKey(),
    parentId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    /** The frame's path inside Incoming. */
    path: text().notNull(),
    name: text().notNull(),
    email: text(),
    /** Set when the card is for a person already on the day (picked from the list). */
    childId: text(),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("subject_mark_parent_idx").on(t.parentId, t.createdAt), uniqueIndex("subject_mark_path_idx").on(t.parentId, t.path)],
);

/** A cost shared by everyone on a group day (location fee, travel). Split across the people when invoices are made. */
export const shootCost = sqliteTable(
  "shoot_cost",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    label: text().notNull(),
    amountCents: integer().notNull(),
    position: integer().notNull().default(0),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("shoot_cost_shoot_idx").on(t.shootId, t.position)],
);

/**
 * The private page a paying organisation uses to see everyone photographed on its group day. The link is signed from
 * `id` and `version` (nothing secret is stored), so it can be shown again, and bumping `version` kills the old link.
 */
export const masterAccess = sqliteTable("master_access", {
  id: text().primaryKey(),
  parentId: text()
    .notNull()
    .unique()
    .references(() => shoot.id, { onDelete: "cascade" }),
  version: integer().notNull().default(1),
  passwordHash: text(),
  expiresAt: integer({ mode: "timestamp_ms" }),
  disabledAt: integer({ mode: "timestamp_ms" }),
  views: integer().notNull().default(0),
  lastViewedAt: integer({ mode: "timestamp_ms" }),
  createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
});

/**
 * One node of a shoot's shot list. A single tree keeps drag and drop simple:
 * people group > person, and location > spot > shot group > pose.
 * `kind` decides where a node may sit; the domain code enforces it.
 */
export const shotNode = sqliteTable(
  "shot_node",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    parentId: text(),
    kind: text({ enum: ["people_group", "person", "location", "spot", "shot_group", "pose"] }).notNull(),
    name: text().notNull(),
    /** A person's age, as typed ("34", "about 60", "toddler"). */
    age: text(),
    /** A person's relationship note, or the notes on a spot, group or pose. */
    note: text(),
    photoId: text(),
    /** The studio contact a person is, when they are one. Plain people have none. */
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    /** A pose that has been shot. */
    done: integer({ mode: "boolean" }).notNull().default(false),
    position: integer().notNull().default(0),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
  },
  (t) => [index("shot_node_shoot_idx").on(t.shootId, t.parentId, t.position)],
);

/** Who is in a shot group. People are ticked individually, so one group can mix people from different people groups. */
export const shotGroupPerson = sqliteTable(
  "shot_group_person",
  {
    groupId: text()
      .notNull()
      .references(() => shotNode.id, { onDelete: "cascade" }),
    personId: text()
      .notNull()
      .references(() => shotNode.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.personId] })],
);

/** An example photo, resized to fit 1200 px and kept in the database so it is backed up with everything else. */
export const shotPhoto = sqliteTable("shot_photo", {
  id: text().primaryKey(),
  shootId: text().references(() => shoot.id, { onDelete: "cascade" }),
  mime: text().notNull(),
  data: blob({ mode: "buffer" }).notNull(),
  createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
});

/**
 * A private, read-only link to a shoot's run sheet and shot list. Whoever has the link can read the sheet until it is
 * turned off. `includeNotes` decides whether notes and contact details are in it; it is off unless the studio ticks it.
 */
export const shootShare = sqliteTable(
  "shoot_share",
  {
    id: text().primaryKey(),
    shootId: text()
      .notNull()
      .references(() => shoot.id, { onDelete: "cascade" }),
    token: text().notNull(),
    includeNotes: integer({ mode: "boolean" }).notNull().default(false),
    createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
    revokedAt: integer({ mode: "timestamp_ms" }),
  },
  (t) => [uniqueIndex("shoot_share_token_idx").on(t.token), index("shoot_share_shoot_idx").on(t.shootId)],
);

/** A pose the studio reuses from shoot to shoot: a name, a note and an example photo (kept in `shot_photo` with no shoot). */
export const poseLibrary = sqliteTable("pose_library", {
  id: text().primaryKey(),
  name: text().notNull(),
  note: text(),
  photoId: text(),
  createdAt: integer({ mode: "timestamp_ms" }).notNull().default(now),
});
