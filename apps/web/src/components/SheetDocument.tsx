import { formatDate, formatTime } from "../lib/time.js";
import { clock, lasts } from "./RunSheet.js";
import type { ShotNode } from "./ShotList.js";

export interface SheetData {
  studioName: string;
  subject: string;
  shootType: string;
  includeNotes: boolean;
  client: { name: string; phone: string | null };
  events: Array<{ title: string; startsAt: number; endsAt: number; allDay: boolean; location: string | null }>;
  contacts: Array<{ role: string; name: string }>;
  timeline: Array<{ id: string; startMinutes: number; durationMinutes: number | null; title: string; location: string | null; notes: string | null }>;
  nodes: ShotNode[];
  timezone: string;
}

/** The run sheet and shot list as a document. Used for the staff print page and for the private link, so they never differ. */
export function SheetDocument({ sheet, photoSrc }: { sheet: SheetData; photoSrc: (photoId: string) => string }) {
  const tz = sheet.timezone;
  const kids = (parentId: string | null, rootIsPeople?: boolean) =>
    sheet.nodes.filter((n) => n.parentId === parentId && (parentId !== null || (rootIsPeople === (n.kind === "people_group")))).sort((a, b) => a.position - b.position);
  const peopleGroups = kids(null, true);
  const locations = kids(null, false);
  const person = (id: string) => sheet.nodes.find((n) => n.id === id);
  const thumb = (n: ShotNode) => (n.photoId ? <img className="sheet-photo" src={photoSrc(n.photoId)} alt="" loading="lazy" /> : null);

  return (
    <article className="run-page">
      <header>
        <p className="eyebrow">{sheet.studioName} · Run sheet</p>
        <h1>{sheet.subject}</h1>
        <p className="run-sub">{sheet.shootType}</p>
      </header>
      <dl className="run-facts">
        {sheet.events.map((ev, i) => (
          <div key={i}>
            <dt>{ev.title || "When"}</dt>
            <dd>
              {formatDate(ev.startsAt, tz, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
              {!ev.allDay ? `, ${formatTime(ev.startsAt, tz)} to ${formatTime(ev.endsAt, tz)}` : ""}
              {ev.location ? <> · {ev.location}</> : null}
            </dd>
          </div>
        ))}
        <div>
          <dt>Client</dt>
          <dd>
            {sheet.client.name}
            {sheet.client.phone ? ` · ${sheet.client.phone}` : ""}
          </dd>
        </div>
        {sheet.contacts.map((c, i) => (
          <div key={i}>
            <dt>{c.role || "Also there"}</dt>
            <dd>{c.name}</dd>
          </div>
        ))}
      </dl>

      {sheet.timeline.length ? (
        <section className="sheet-section">
          <h2>Timeline</h2>
          <ol className="run-table">
            {sheet.timeline.map((it) => (
              <li key={it.id}>
                <div className="t">
                  <b>{clock(it.startMinutes)}</b>
                  {it.durationMinutes ? <span>{lasts(it.durationMinutes)}</span> : null}
                </div>
                <div className="w">
                  <b>{it.title}</b>
                  {it.location ? <span>{it.location}</span> : null}
                  {it.notes ? <p>{it.notes}</p> : null}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {peopleGroups.length ? (
        <section className="sheet-section">
          <h2>People</h2>
          {peopleGroups.map((g) => (
            <div key={g.id} className="sheet-block">
              <h3>{g.name}</h3>
              <ul className="sheet-people">
                {kids(g.id).map((p) => (
                  <li key={p.id}>
                    {thumb(p) ?? <span className="sheet-photo blank" aria-hidden="true" />}
                    <div>
                      <b>{p.name}</b>
                      {p.age ? <span>{p.age}</span> : null}
                      {p.note ? <p>{p.note}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : null}

      {locations.length ? (
        <section className="sheet-section">
          <h2>Shot list</h2>
          {locations.map((l) => (
            <div key={l.id} className="sheet-block">
              <h3>
                {l.name}
              </h3>
              {l.note ? <p className="sheet-note">{l.note}</p> : null}
              {l.photoId ? <img className="sheet-photo wide" src={photoSrc(l.photoId)} alt="" loading="lazy" /> : null}
              {kids(l.id).map((s) => (
                <div key={s.id} className="sheet-spot">
                  <h4>{s.name}</h4>
                  {s.note ? <p className="sheet-note">{s.note}</p> : null}
                  {s.photoId ? <img className="sheet-photo wide" src={photoSrc(s.photoId)} alt="" loading="lazy" /> : null}
                  {kids(s.id).map((g) => (
                    <div key={g.id} className="sheet-group">
                      <h5>{g.name}</h5>
                      {g.personIds.length ? <p className="sheet-note">{g.personIds.map((id) => person(id)?.name).filter(Boolean).join(", ")}</p> : null}
                      {g.note ? <p className="sheet-note">{g.note}</p> : null}
                      <ul className="sheet-poses">
                        {kids(g.id).map((po) => (
                          <li key={po.id}>
                            <span className="box" aria-hidden="true" />
                            {thumb(po)}
                            <div>
                              <b>{po.name}</b>
                              {po.note ? <p>{po.note}</p> : null}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </section>
      ) : null}
    </article>
  );
}
