import { useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactElement } from "react";
import { Button, Callout, Dialog, EmptyState, Field, Icon, Spinner, TextInput, useToast } from "@openportrait/ui";
import { api, ApiError } from "../lib/api.js";
import { useSubmit } from "../lib/useForm.js";
import { useLoad } from "../lib/useLoad.js";

export type ShotKind = "people_group" | "person" | "location" | "spot" | "shot_group" | "pose";

export interface ShotNode {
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
  personIds: string[];
}

const CHILD: Record<ShotKind, ShotKind | null> = { people_group: "person", person: null, location: "spot", spot: "shot_group", shot_group: "pose", pose: null };
const WORD: Record<ShotKind, string> = { people_group: "Group of people", person: "Person", location: "Location", spot: "Spot", shot_group: "Shot group", pose: "Pose" };
const NAME_HINT: Record<ShotKind, string> = {
  people_group: "Bride's family",
  person: "Ann Smith",
  location: "The pier",
  spot: "By the lighthouse",
  shot_group: "Bride and sisters",
  pose: "Walking toward the camera, laughing",
};

export const photoUrl = (shootId: string, photoId: string) => `/api/studio/shoots/${shootId}/shot-list-photos/${photoId}`;
const byPosition = (a: ShotNode, b: ShotNode) => a.position - b.position;

/** Upload an image file and return the new photo's id. */
async function uploadPhoto(shootId: string, file: File): Promise<string> {
  const res = await fetch(`/api/studio/shoots/${shootId}/shot-list-photos`, { method: "PUT", headers: { "content-type": file.type || "image/jpeg" }, body: file, credentials: "same-origin" });
  const data = (await res.json().catch(() => ({}))) as { photoId?: string; message?: string };
  if (!res.ok || !data.photoId) throw new ApiError(res.status, data.message ?? "That image couldn't be uploaded.");
  return data.photoId;
}

type Editing = { node: ShotNode } | { kind: ShotKind; parentId: string | null } | null;

/** The shoot's shot list: who is there, then each location, spot, shot group and pose. Cards drag to reorder. */
export function ShotListPanel({ shootId }: { shootId: string }) {
  const { data, error, loading, setData, reload } = useLoad<{ nodes: ShotNode[] }>(`/shoots/${shootId}/shot-list`);
  const toast = useToast();
  const [editing, setEditing] = useState<Editing>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [libraryFor, setLibraryFor] = useState<string | null>(null);
  const nodes = data?.nodes ?? [];
  const kids = (parentId: string | null, top: "people" | "places") =>
    nodes.filter((n) => n.parentId === parentId && (parentId !== null || (top === "people") === (n.kind === "people_group"))).sort(byPosition);
  const dragged = nodes.find((n) => n.id === dragId) ?? null;

  const move = async (node: ShotNode, parentId: string | null, index: number) => {
    const before = data;
    try {
      const res = await api<{ nodes: ShotNode[] }>(`/shoots/${shootId}/shot-list/${node.id}/move`, { body: { parentId, index } });
      setData(res);
    } catch (err) {
      setData(before);
      toast(err instanceof Error ? err.message : "Couldn't move that.", "bad");
    }
  };
  /** Drop on a card: take its place among its siblings. */
  const dropOnCard = (e: DragEvent, target: ShotNode) => {
    e.preventDefault();
    e.stopPropagation();
    const d = dragged;
    setDragId(null);
    if (!d || d.id === target.id || d.kind !== target.kind) return;
    const siblings = nodes.filter((n) => n.parentId === target.parentId && (target.parentId !== null || (n.kind === "people_group") === (target.kind === "people_group"))).sort(byPosition);
    let index = siblings.findIndex((s) => s.id === target.id);
    const from = siblings.findIndex((s) => s.id === d.id);
    if (from !== -1 && from < index) index -= 1;
    void move(d, target.parentId, index);
  };
  /** Drop in a parent's empty space: go to the end of its children. */
  const dropInside = (e: DragEvent, parent: ShotNode) => {
    e.preventDefault();
    e.stopPropagation();
    const d = dragged;
    setDragId(null);
    if (!d || CHILD[parent.kind] !== d.kind || d.parentId === parent.id) return;
    void move(d, parent.id, nodes.filter((n) => n.parentId === parent.id).length);
  };

  const people = nodes.filter((n) => n.kind === "person");
  const toggle = async (n: ShotNode) => {
    const before = data;
    setData({ nodes: nodes.map((x) => (x.id === n.id ? { ...x, done: !x.done } : x)) });
    try {
      await api(`/shoots/${shootId}/shot-list/${n.id}`, { method: "PATCH", body: { done: !n.done } });
    } catch (err) {
      setData(before);
      toast(err instanceof Error ? err.message : "Couldn't save that.", "bad");
    }
  };

  const renderNode = (n: ShotNode, top: "people" | "places"): ReactElement => {
    const childKind = CHILD[n.kind];
    const children = kids(n.id, top);
    const canDrop = dragged !== null && childKind === dragged.kind && dragged.parentId !== n.id;
    const posesDone = n.kind === "spot" || n.kind === "shot_group" ? countPoses(nodes, n.id) : null;
    const members = n.kind === "shot_group" ? n.personIds.map((id) => people.find((p) => p.id === id)).filter((p): p is ShotNode => Boolean(p)) : [];
    return (
      <li key={n.id} className={`shot-node k-${n.kind}${dragId === n.id ? " dragging" : ""}${dragged && dragged.kind === n.kind && dragged.id !== n.id ? " drop-target" : ""}`}>
        <div
          className="shot-card"
          draggable
          onDragStart={(e) => {
            e.stopPropagation();
            setDragId(n.id);
            e.dataTransfer.setData("text/plain", n.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setDragId(null)}
          onDragOver={(e) => {
            if (dragged && dragged.kind === n.kind && dragged.id !== n.id) e.preventDefault();
          }}
          onDrop={(e) => dropOnCard(e, n)}
        >
          <span className="shot-grip" aria-hidden="true">⋮⋮</span>
          {n.kind === "pose" ? (
            <button type="button" className={`shot-tick${n.done ? " on" : ""}`} role="checkbox" aria-checked={n.done} aria-label={`${n.name}: shot`} onClick={() => void toggle(n)}>
              {n.done ? <Icon name="check" /> : null}
            </button>
          ) : null}
          {n.kind === "people_group" ? null : n.photoId ? <img className="shot-thumb" src={photoUrl(shootId, n.photoId)} alt="" loading="lazy" /> : <span className="shot-thumb blank" aria-hidden="true"><Icon name="image" /></span>}
          <div className="shot-main">
            <b className={n.done ? "struck" : ""}>{n.name}</b>
            {n.kind === "person" && n.age ? <span className="shot-age">{n.age}</span> : null}
            {members.length ? <span className="shot-sub">{members.map((m) => m.name).join(", ")}</span> : null}
            {n.note ? <span className="shot-sub">{n.note}</span> : null}
            {posesDone ? <span className="shot-sub">{posesDone.done} of {posesDone.total} shot</span> : null}
          </div>
          <Button size="sm" variant="ghost" className="icon" icon="edit" aria-label={`Edit ${n.name}`} onClick={() => setEditing({ node: n })} />
        </div>
        {childKind ? (
          <div className={`shot-kids${canDrop ? " can-drop" : ""}`} onDragOver={(e) => canDrop && e.preventDefault()} onDrop={(e) => dropInside(e, n)}>
            {children.length ? <ul className="shot-list">{children.map((c) => renderNode(c, top))}</ul> : null}
            <div className="shot-add-row">
              <Button size="sm" variant="ghost" icon="plus" onClick={() => setEditing({ kind: childKind, parentId: n.id })}>
                Add {WORD[childKind].toLowerCase()}
              </Button>
              {n.kind === "shot_group" ? (
                <Button size="sm" variant="ghost" icon="image" onClick={() => setLibraryFor(n.id)}>
                  From pose library
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </li>
    );
  };

  const section = (top: "people" | "places") => {
    const rootKind: ShotKind = top === "people" ? "people_group" : "location";
    const roots = kids(null, top);
    return (
      <div className="shot-section">
        <div className="shot-section-head">
          <h3>{top === "people" ? "People" : "Locations"}</h3>
          <Button size="sm" icon="plus" onClick={() => setEditing({ kind: rootKind, parentId: null })}>
            Add {WORD[rootKind].toLowerCase()}
          </Button>
        </div>
        {roots.length ? (
          <ul className="shot-list">{roots.map((r) => renderNode(r, top))}</ul>
        ) : (
          <p className="hint">{top === "people" ? "Add the families and groups who will be there, with a photo and a note about each person." : "Add each place you'll shoot, then the spots, groups and poses at it."}</p>
        )}
      </div>
    );
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Shot list</h2>
          <p>Who is there, and the spots, groups and poses to get. Drag cards to reorder.</p>
        </div>
      </div>
      <div className="panel-body">
        {error ? <Callout tone="bad">{error}</Callout> : null}
        {loading && !data ? <Spinner label="Loading the shot list" /> : null}
        {data && nodes.length === 0 ? (
          <EmptyState icon="camera" title="No shot list yet">
            Start with who will be there, then plan each location: spots, who is in each shot, and the poses. Add example photos so nothing is missed on the day.
          </EmptyState>
        ) : null}
        {data ? (
          <>
            {section("people")}
            {section("places")}
          </>
        ) : null}
      </div>
      <ShotDialog
        shootId={shootId}
        target={editing}
        nodes={nodes}
        onClose={() => setEditing(null)}
        onChanged={async () => {
          await reload();
        }}
        onMove={move}
      />
      <LibraryDialog shootId={shootId} groupId={libraryFor} onClose={() => setLibraryFor(null)} onAdded={(res) => { setData(res); setLibraryFor(null); }} />
    </section>
  );
}

function countPoses(nodes: ShotNode[], id: string) {
  const under = (pid: string): ShotNode[] => nodes.filter((n) => n.parentId === pid).flatMap((n) => (n.kind === "pose" ? [n] : under(n.id)));
  const poses = under(id);
  return poses.length ? { done: poses.filter((p) => p.done).length, total: poses.length } : null;
}

function ShotDialog({ shootId, target, nodes, onClose, onChanged, onMove }: { shootId: string; target: Editing; nodes: ShotNode[]; onClose: () => void; onChanged: () => Promise<void>; onMove: (n: ShotNode, parentId: string | null, index: number) => Promise<void> }) {
  const toast = useToast();
  const existing = target && "node" in target ? target.node : null;
  const kind: ShotKind | null = target ? ("node" in target ? target.node.kind : target.kind) : null;
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [note, setNote] = useState("");
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [personIds, setPersonIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!target) return;
    setName(existing?.name ?? "");
    setAge(existing?.age ?? "");
    setNote(existing?.note ?? "");
    setPhotoId(existing?.photoId ?? null);
    setPersonIds(existing?.personIds ?? []);
    setUploadError(null);
    setPicking(false);
  }, [target, existing]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setUploading(true);
    setUploadError(null);
    try {
      setPhotoId(await uploadPhoto(shootId, f));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "That image couldn't be uploaded.");
    } finally {
      setUploading(false);
      if (file.current) file.current.value = "";
    }
  };

  const fromGallery = async (galleryPhotoId: string) => {
    setUploading(true);
    setUploadError(null);
    try {
      const r = await api<{ photoId: string }>(`/shoots/${shootId}/shot-list-photos/from-gallery`, { body: { photoId: galleryPhotoId } });
      setPhotoId(r.photoId);
      setPicking(false);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "That photo couldn't be used.");
    } finally {
      setUploading(false);
    }
  };
  const library = useSubmit(async () => {
    if (!existing) return false;
    await api(`/shoots/${shootId}/shot-list/${existing.id}/save-to-library`, { method: "POST", body: {} });
    return true;
  });

  const save = useSubmit(async () => {
    if (!kind || !target) return false;
    if (existing) {
      await api(`/shoots/${shootId}/shot-list/${existing.id}`, { method: "PATCH", body: { name, note, photoId, ...(kind === "person" ? { age } : {}), ...(kind === "shot_group" ? { personIds } : {}) } });
    } else {
      const created = await api<ShotNode>(`/shoots/${shootId}/shot-list`, { body: { kind, parentId: "parentId" in target ? target.parentId : null, name, note, ...(kind === "person" ? { age } : {}) } });
      const extra = { ...(photoId ? { photoId } : {}), ...(kind === "shot_group" && personIds.length ? { personIds } : {}) };
      if (Object.keys(extra).length) await api(`/shoots/${shootId}/shot-list/${created.id}`, { method: "PATCH", body: extra });
    }
    return true;
  });
  const remove = useSubmit(() => api(`/shoots/${shootId}/shot-list/${existing?.id}`, { method: "DELETE" }));
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (await save.submit()) {
      toast(existing ? "Saved" : `${WORD[kind!]} added`);
      await onChanged();
      onClose();
    }
  };
  const siblings = existing ? nodes.filter((n) => n.parentId === existing.parentId && (existing.parentId !== null || (n.kind === "people_group") === (existing.kind === "people_group"))).sort(byPosition) : [];
  const at = existing ? siblings.findIndex((s) => s.id === existing.id) : -1;
  const nudge = async (by: -1 | 1) => {
    if (!existing) return;
    await onMove(existing, existing.parentId, at + by);
  };
  const people = nodes.filter((n) => n.kind === "person");
  const childCount = existing ? nodes.filter((n) => n.parentId === existing.id).length : 0;

  return (
    <Dialog
      open={target !== null}
      onClose={onClose}
      title={kind ? `${existing ? "Edit" : "Add"} ${WORD[kind].toLowerCase()}` : ""}
      footer={
        <>
          {existing ? (
            <Button
              variant="ghost"
              className="danger"
              loading={remove.busy}
              style={{ marginRight: "auto" }}
              onClick={async () => {
                if (childCount && !window.confirm(`Remove "${existing.name}" and the ${childCount} item${childCount === 1 ? "" : "s"} inside it?`)) return;
                if ((await remove.submit()) !== undefined) {
                  toast("Removed");
                  await onChanged();
                  onClose();
                }
              }}
            >
              Remove
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="shot-form" loading={save.busy} disabled={!name.trim() || uploading || picking}>
            {existing ? "Save" : "Add"}
          </Button>
        </>
      }
    >
      {picking ? <GalleryPhotoPicker busy={uploading} error={uploadError} onPick={(id) => void fromGallery(id)} onBack={() => setPicking(false)} /> : null}
      <form id="shot-form" onSubmit={go} noValidate className="form-grid" hidden={picking}>
        {save.error || remove.error ? (
          <div className="span-2">
            <Callout tone="bad">{save.error ?? remove.error}</Callout>
          </div>
        ) : null}
        {kind ? (
          <>
            <Field className="span-2" label="Name">
              {(p) => <TextInput {...p} autoComplete="off" autoFocus value={name} maxLength={160} placeholder={NAME_HINT[kind]} onChange={(e) => setName(e.target.value)} />}
            </Field>
            {kind === "person" ? (
              <Field className="span-2" label="Age" hint="Optional. A number or a few words.">
                {(p) => <TextInput {...p} autoComplete="off" value={age} maxLength={40} onChange={(e) => setAge(e.target.value)} />}
              </Field>
            ) : null}
            <Field className="span-2" label={kind === "person" ? "Relationship notes" : "Notes"} hint={kind === "person" ? "Optional. Marital status, who to keep apart, who needs extra time." : "Optional."}>
              {(p) => <textarea {...p} className="input" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />}
            </Field>
            {kind === "shot_group" ? (
              <fieldset className="span-2 shot-people-pick">
                <legend>Who is in this shot</legend>
                {people.length === 0 ? <p className="hint">Add people at the top of the shot list first.</p> : null}
                {people.map((p) => (
                  <label key={p.id} className="check">
                    <input type="checkbox" checked={personIds.includes(p.id)} onChange={(e) => setPersonIds((ids) => (e.target.checked ? [...ids, p.id] : ids.filter((i) => i !== p.id)))} />
                    <span>{p.name}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            <div className="span-2 shot-photo-field">
              <span className="label">Example photo</span>
              <div className="shot-photo-row">
                {photoId ? <img src={photoUrl(shootId, photoId)} alt="Example" className="shot-photo-preview" /> : <span className="shot-photo-preview blank"><Icon name="image" /></span>}
                <div className="shot-photo-actions">
                  <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void pick(e.target.files?.[0])} />
                  <Button size="sm" icon="plus" loading={uploading} onClick={() => file.current?.click()}>
                    {photoId ? "Replace photo" : "Upload photo"}
                  </Button>
                  <Button size="sm" icon="image" disabled={uploading} onClick={() => setPicking(true)}>
                    From a gallery
                  </Button>
                  {photoId ? (
                    <Button size="sm" variant="ghost" onClick={() => setPhotoId(null)}>
                      Remove photo
                    </Button>
                  ) : null}
                </div>
              </div>
              {uploadError ? <Callout tone="bad">{uploadError}</Callout> : null}
            </div>
            {existing && kind === "pose" ? (
              <div className="span-2">
                <Button
                  size="sm"
                  icon="plus"
                  loading={library.busy}
                  onClick={async () => {
                    if (await library.submit()) toast("Saved to the pose library");
                  }}
                >
                  Save to pose library
                </Button>
                <p className="hint">Saves the name, note and photo as last saved here. Save your changes first.</p>
                {library.error ? <Callout tone="bad">{library.error}</Callout> : null}
              </div>
            ) : null}
            {existing && siblings.length > 1 ? (
              <div className="span-2 shot-nudge">
                <span className="label">Order</span>
                <Button size="sm" disabled={at <= 0} onClick={() => void nudge(-1)}>
                  Move up
                </Button>
                <Button size="sm" disabled={at < 0 || at >= siblings.length - 1} onClick={() => void nudge(1)}>
                  Move down
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </form>
    </Dialog>
  );
}

interface GalleryItem {
  id: string;
  title: string;
}
interface GalleryPhoto {
  id: string;
  filename: string;
  thumb: string | null;
  state: string;
}

/** Pick one photo from any of the studio's galleries. The server copies it, resized, onto the shoot. */
function GalleryPhotoPicker({ onPick, onBack, busy, error }: { onPick: (photoId: string) => void; onBack: () => void; busy: boolean; error: string | null }) {
  const list = useLoad<{ galleries: GalleryItem[] }>("/galleries");
  const [galleryId, setGalleryId] = useState("");
  const detail = useLoad<{ photos: GalleryPhoto[] }>(galleryId ? `/galleries/${galleryId}` : null);
  const photos = (detail.data?.photos ?? []).filter((p) => p.state !== "missing" && p.thumb);
  return (
    <div className="shot-gallery-pick">
      <Button size="sm" variant="ghost" icon="arrowLeft" onClick={onBack}>
        Back
      </Button>
      {error ? <Callout tone="bad">{error}</Callout> : null}
      {list.error ? <Callout tone="bad">{list.error}</Callout> : null}
      {list.loading && !list.data ? <Spinner label="Loading galleries" /> : null}
      {list.data && list.data.galleries.length === 0 ? <p className="hint">You have no galleries yet.</p> : null}
      {list.data?.galleries.length ? (
        <Field label="Gallery">
          {(p) => (
            <select {...p} className="input" value={galleryId} onChange={(e) => setGalleryId(e.target.value)}>
              <option value="">Choose a gallery</option>
              {list.data!.galleries.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {galleryId && detail.loading && !detail.data ? <Spinner label="Loading photos" /> : null}
      {galleryId && detail.data && photos.length === 0 ? <p className="hint">No photos with previews in this gallery yet.</p> : null}
      <div className="shot-pick-grid" aria-busy={busy}>
        {photos.map((p) => (
          <button key={p.id} type="button" className="shot-pick" disabled={busy} aria-label={`Use ${p.filename}`} title={p.filename} style={{ backgroundImage: `url(${p.thumb})` }} onClick={() => onPick(p.id)} />
        ))}
      </div>
    </div>
  );
}

interface LibraryPose {
  id: string;
  name: string;
  note: string | null;
  hasPhoto: boolean;
}

/** Choose poses the studio saved earlier and add them to a shot group. */
function LibraryDialog({ shootId, groupId, onClose, onAdded }: { shootId: string; groupId: string | null; onClose: () => void; onAdded: (res: { nodes: ShotNode[] }) => void }) {
  const toast = useToast();
  const lib = useLoad<{ poses: LibraryPose[] }>(groupId ? "/pose-library" : null);
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => setChosen([]), [groupId]);
  const add = useSubmit(() => api<{ nodes: ShotNode[] }>(`/shoots/${shootId}/shot-list/${groupId}/add-from-library`, { body: { poseIds: chosen } }));
  const remove = async (p: LibraryPose) => {
    if (!window.confirm(`Remove "${p.name}" from the pose library? Poses already on shoots stay.`)) return;
    try {
      await api(`/pose-library/${p.id}`, { method: "DELETE" });
      setChosen((c) => c.filter((i) => i !== p.id));
      await lib.reload();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Couldn't remove that.", "bad");
    }
  };
  const poses = lib.data?.poses ?? [];
  return (
    <Dialog
      open={groupId !== null}
      onClose={onClose}
      title="Add from the pose library"
      description="Poses you saved from earlier shoots. Each comes with its own copy of the photo."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={add.busy}
            disabled={chosen.length === 0}
            onClick={async () => {
              const r = await add.submit();
              if (r) {
                toast(chosen.length === 1 ? "Pose added" : `${chosen.length} poses added`);
                onAdded(r);
              }
            }}
          >
            {chosen.length ? `Add ${chosen.length} pose${chosen.length === 1 ? "" : "s"}` : "Add"}
          </Button>
        </>
      }
    >
      {add.error || lib.error ? <Callout tone="bad">{add.error ?? lib.error}</Callout> : null}
      {lib.loading && !lib.data ? <Spinner label="Loading the library" /> : null}
      {lib.data && poses.length === 0 ? (
        <EmptyState icon="image" title="No saved poses yet">
          Open a pose on any shoot and choose "Save to pose library". It will be here next time.
        </EmptyState>
      ) : null}
      <ul className="shot-lib">
        {poses.map((p) => (
          <li key={p.id}>
            <label className="shot-lib-pick">
              <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, p.id] : c.filter((i) => i !== p.id)))} />
              {p.hasPhoto ? <img className="shot-thumb" src={`/api/studio/pose-library/${p.id}/photo`} alt="" loading="lazy" /> : <span className="shot-thumb blank" aria-hidden="true"><Icon name="image" /></span>}
              <span className="shot-main">
                <b>{p.name}</b>
                {p.note ? <span className="shot-sub">{p.note}</span> : null}
              </span>
            </label>
            <Button size="sm" variant="ghost" className="icon danger" icon="trash" aria-label={`Remove ${p.name} from the library`} onClick={() => void remove(p)} />
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
