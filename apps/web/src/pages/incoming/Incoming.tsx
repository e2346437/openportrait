import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Button, Callout, Dialog, EmptyState, Icon, PageHeader, Panel, Spinner, useToast } from "@openportrait/ui";
import { api } from "../../lib/api.js";
import { plural } from "../../lib/galleries.js";
import type { TetherSources } from "../../lib/tether.js";
import { useLoad } from "../../lib/useLoad.js";
import { NameCardSort } from "./NameCardSort.js";
import "./incoming.css";

interface IncomingFile {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  ready: boolean;
}
interface Group {
  key: string;
  label: string;
  date: string;
  files: IncomingFile[];
  bytes: number;
  suggestions: Array<{ id: string; subject: string }>;
}
interface Incoming {
  groups: Group[];
  total: number;
  dir: string;
}
interface DeleteResult {
  deleted: number;
  bytes: number;
  skipped: Array<{ path: string; reason: string }>;
  keepDays: number;
}
/** What the delete dialog is asking about: the photos the screen showed, and where they came from. */
interface DeleteAsk {
  paths: string[];
  bytes: number;
  /** Set when a whole folder is being deleted. */
  folder?: string;
  /** Photos in that folder that are still arriving and so will stay. */
  arriving: number;
  folders: string[];
}
interface MoveResult {
  moved: number;
  skipped: Array<{ path: string; reason: string }>;
  folder: string;
}

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const thumb = (p: string) => `/api/studio/tether/incoming/photo?path=${encodeURIComponent(p)}`;
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** Camera files that arrived over SFTP, ready to be sorted into each shoot's RAW folder. */
export function IncomingPage() {
  const toast = useToast();
  const { data, error, loading, reload } = useLoad<Incoming>("/incoming");
  const shoots = useLoad<TetherSources>("/tether/sources");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [moving, setMoving] = useState(false);
  const [result, setResult] = useState<MoveResult | null>(null);
  const [sorting, setSorting] = useState<string | null>(null);
  const [ask, setAsk] = useState<DeleteAsk | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const days = useLoad<{ items: Array<{ id: string; subject: string; kind: string }> }>("/shoots?status=active&limit=200");
  const groupDays = (days.data?.items ?? []).filter((s) => s.kind === "group_day");

  // New files keep arriving while the camera is shooting, so look again every few seconds.
  useEffect(() => {
    const t = window.setInterval(() => void reload(), 8000);
    return () => window.clearInterval(t);
  }, [reload]);

  // Forget picks for files that are gone (moved here or by Lightroom).
  const present = useMemo(() => new Set(data?.groups.flatMap((g) => g.files.map((f) => f.path)) ?? []), [data]);
  useEffect(() => setSelected((s) => new Set([...s].filter((p) => present.has(p)))), [present]);

  const options = shoots.data?.shoots ?? [];
  const picked = data?.groups.filter((g) => g.files.some((f) => selected.has(f.path))) ?? [];
  const suggestion = picked.length === 1 ? picked[0]!.suggestions[0]?.id : undefined;
  useEffect(() => {
    if (suggestion) setTarget(suggestion);
  }, [suggestion]);

  const toggle = (path: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  const toggleGroup = (g: Group) =>
    setSelected((s) => {
      const n = new Set(s);
      const ready = g.files.filter((f) => f.ready).map((f) => f.path);
      if (ready.every((p) => n.has(p))) ready.forEach((p) => n.delete(p));
      else ready.forEach((p) => n.add(p));
      return n;
    });

  const move = async () => {
    setMoving(true);
    setResult(null);
    try {
      const r = await api<MoveResult>("/incoming/move", { method: "POST", body: { shootId: target, paths: [...selected] } });
      setResult(r);
      setSelected(new Set());
      toast(`Moved ${plural(r.moved, "photo")} to ${options.find((o) => o.id === target)?.subject ?? "the shoot"}`);
      await reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    } finally {
      setMoving(false);
    }
  };

  const askSelected = () => {
    const files = data?.groups.flatMap((g) => g.files).filter((f) => selected.has(f.path)) ?? [];
    setDeleteError("");
    setAsk({ paths: files.map((f) => f.path), bytes: files.reduce((n, f) => n + f.size, 0), arriving: 0, folders: picked.map((g) => g.label) });
  };
  const askFolder = (g: Group) => {
    const ready = g.files.filter((f) => f.ready);
    setDeleteError("");
    setAsk({ paths: ready.map((f) => f.path), bytes: ready.reduce((n, f) => n + f.size, 0), folder: g.label, arriving: g.files.length - ready.length, folders: [g.label] });
  };
  const confirmDelete = async () => {
    if (!ask) return;
    setDeleting(true);
    setDeleteError("");
    try {
      const r = await api<DeleteResult>("/incoming/delete", { method: "POST", body: { paths: ask.paths } });
      setAsk(null);
      setSelected(new Set());
      setResult(r.skipped.length ? { moved: 0, skipped: r.skipped, folder: "" } : null);
      toast(r.deleted ? `Deleted ${plural(r.deleted, "photo")} (${size(r.bytes)}). They're held for ${r.keepDays} days, then removed.` : "Nothing was deleted.", r.deleted ? "ok" : "bad");
      await reload();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <PageHeader title="Incoming" description="Photos sent from your camera, waiting to be sorted into a shoot's RAW folder." actions={<Link className="btn" to="/studio/tether"><Icon name="lan" /> Tethering</Link>} />

      {error && !data ? (
        <Callout tone="bad" title="Couldn't read the Incoming folder" action={<Button size="sm" onClick={() => reload()}>Try again</Button>}>
          {error}
        </Callout>
      ) : !data ? (
        <div className="detail-loading" aria-busy="true" aria-label="Loading">
          <Spinner />
        </div>
      ) : (
        <div className="stack">
          <Callout tone="info" title="Prefer Lightroom or Aftershoot?">
            You can open this folder straight from your computer instead. On your network it's the share that's mapped to <span className="mono">{data.dir}</span>. Nothing here is shown to clients, and nothing is deleted unless you choose to.
          </Callout>

          {result?.skipped.length ? (
            <Callout tone="warn" title={`${plural(result.skipped.length, "photo")} stayed in Incoming`}>
              {[...new Set(result.skipped.map((s) => s.reason))].join(" ")}
            </Callout>
          ) : null}

          {data.groups.length === 0 ? (
            <Panel>
              <EmptyState icon="inbox" title="Nothing waiting">
                Photos your camera uploads over SFTP appear here as they arrive. <Link to="/studio/tether">Open Tethering</Link> to watch them land full screen.
              </EmptyState>
            </Panel>
          ) : (
            data.groups.map((g) => {
              const ready = g.files.filter((f) => f.ready);
              const all = ready.length > 0 && ready.every((f) => selected.has(f.path));
              return (
                <Panel key={g.key || "_"}>
                  <div className="in-head">
                    <div>
                      <h2 className="in-title">{g.label}</h2>
                      <span className="hint">
                        {dayLabel(g.date)} · {plural(g.files.length, "photo")} · {size(g.bytes)}
                        {g.suggestions.length ? ` · Looks like ${g.suggestions.map((s) => s.subject).join(" or ")}` : ""}
                      </span>
                    </div>
                    {sorting === g.key ? null : (
                      <div className="actions">
                        {groupDays.length && ready.length ? (
                          <Button size="sm" onClick={() => { setSorting(g.key); setSelected(new Set()); }}>
                            Sort by name cards
                          </Button>
                        ) : null}
                        <Button size="sm" onClick={() => toggleGroup(g)} disabled={ready.length === 0}>
                          {all ? "Clear" : `Select all ${ready.length}`}
                        </Button>
                        <Button size="sm" variant="danger" icon="trash" onClick={() => askFolder(g)} disabled={ready.length === 0} aria-label={`Delete folder ${g.label}`}>
                          Delete folder…
                        </Button>
                      </div>
                    )}
                  </div>
                  {sorting === g.key ? (
                    <NameCardSort files={g.files} days={groupDays} thumb={Thumb} onClose={() => setSorting(null)} onDone={async () => { setSorting(null); await reload(); }} />
                  ) : null}
                  <div style={sorting === g.key ? { display: "none" } : undefined} className={`agrid${selected.size ? " selecting" : ""}`}>
                    {g.files.map((f) => (
                      <button key={f.path} type="button" className={`acell${f.ready ? "" : " pending"}`} aria-pressed={selected.has(f.path)} disabled={!f.ready} aria-label={`${f.name}${f.ready ? "" : ", still arriving"}`} onClick={() => toggle(f.path)}>
                        {f.ready ? <Thumb path={f.path} /> : <span className="acell-ph"><Icon name="refresh" /></span>}
                        {!f.ready ? <span className="tag">Arriving</span> : null}
                        <span className="sel">{selected.has(f.path) ? <Icon name="check" width={14} height={14} /> : null}</span>
                        <span className="fname">{f.name}</span>
                      </button>
                    ))}
                  </div>
                </Panel>
              );
            })
          )}

          {selected.size ? (
            <div className="bulk" role="region" aria-label="Selected photos">
              <span className="n">{plural(selected.size, "photo")} selected</span>
              <label className="sr-only" htmlFor="in-target">
                Move to shoot
              </label>
              <select id="in-target" className="input slim in-target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Move to which shoot?</option>
                {options.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.subject} · {s.shootType}
                  </option>
                ))}
              </select>
              <Button size="sm" variant="primary" onClick={move} disabled={!target || moving}>
                {moving ? "Moving…" : "Move to shoot"}
              </Button>
              <Button size="sm" icon="trash" onClick={askSelected}>
                Delete…
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear
              </Button>
            </div>
          ) : loading || shoots.loading ? null : data.groups.length && !options.length ? (
            <Callout tone="neutral" title="No shoots with a folder yet">Create a shoot (it gets its folder when it has a date), then come back to sort these into it.</Callout>
          ) : null}
        </div>
      )}

      <Dialog
        open={ask !== null}
        onClose={() => (deleting ? undefined : setAsk(null))}
        title={ask?.folder ? `Delete the folder “${ask.folder}”?` : `Delete ${plural(ask?.paths.length ?? 0, "photo")}?`}
        description={`${plural(ask?.paths.length ?? 0, "photo")} · ${size(ask?.bytes ?? 0)}${ask?.folder ? "" : ` · from ${ask?.folders.join(", ")}`}`}
        footer={
          <>
            <Button onClick={() => setAsk(null)} disabled={deleting}>Cancel</Button>
            <Button variant="danger" icon="trash" loading={deleting} onClick={() => void confirmDelete()}>
              {ask?.paths.length === 1 ? "Delete photo" : `Delete ${ask?.paths.length ?? 0} photos`}
            </Button>
          </>
        }
      >
        <div className="stack">
          <p>
            {ask?.folder ? "Every photo in this folder will be deleted. " : "These photos will be deleted. "}
            They leave Incoming right away and aren't in any shoot or gallery. They are held in a hidden <span className="mono">.deleted</span> folder for 7 days, so an administrator can still put them back from the share, and are then removed from the disk for good.
          </p>
          {ask?.arriving ? <p className="hint">{plural(ask.arriving, "photo")} still arriving from the camera will stay.</p> : null}
          {deleteError ? <Callout tone="bad" title="Couldn't delete">{deleteError}</Callout> : null}
        </div>
      </Dialog>
    </>
  );
}

function Thumb({ path }: { path: string }) {
  const [bad, setBad] = useState(false);
  return bad ? (
    <span className="acell-ph" title="No preview in this file">
      <Icon name="image" />
    </span>
  ) : (
    <img src={thumb(path)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />
  );
}
