import { useEffect } from "react";
import { useParams } from "react-router";
import { Button, Icon, Spinner, StatusChip, type Tone } from "@openportrait/ui";
import { publicApi } from "../../lib/api.js";
import { RichText } from "../../components/RichText.js";
import { clock, lasts } from "../../components/RunSheet.js";
import { formatDate, formatTime, ms } from "../../lib/time.js";
import { formatMoney } from "../../lib/money.js";
import { useLoad } from "../../lib/useLoad.js";
import { PublicMessage } from "./PublicShell.js";

interface When { title: string; startsAt: string | number; endsAt: string | number; allDay: boolean; location: string | null }
interface View {
  audience: "client" | "team";
  studioName: string;
  timezone: string;
  logo: string | null;
  currency?: string;
  shoot: { subject: string; type: string; status: string };
  sections: string[];
  schedule: When[];
  runSheet?: Array<{ id: string; startMinutes: number; durationMinutes: number | null; title: string; location: string | null; notes: string | null }>;
  contacts?: Array<{ name: string; role: string; email: string | null; phone: string | null }>;
  orders?: Array<{ title: string; label: string; kind: "quote" | "invoice"; state: string; totalCents: number; balanceCents: number; link: string | null }>;
  contracts?: Array<{ title: string; state: string; link: string | null }>;
  questionnaires?: Array<{ title: string; status: string; link: string | null }>;
  galleries?: Array<{ title: string; link: string | null }>;
  notes?: string | null;
}

const ORDER_STATE: Record<string, { label: string; tone: Tone }> = {
  sent: { label: "Awaiting your answer", tone: "warn" },
  unpaid: { label: "Unpaid", tone: "warn" },
  partial: { label: "Partly paid", tone: "info" },
  paid: { label: "Paid", tone: "ok" },
  expired: { label: "Expired", tone: "neutral" },
  declined: { label: "Declined", tone: "neutral" },
};

/** Where a card's action goes: the page the client already uses for that paper. Draws nothing on the team link. */
function Action({ href, label, done }: { href: string | null; label: string; done?: boolean }) {
  if (!href) return null;
  return (
    <a className={`btn sm${done ? "" : " primary"}`} href={href}>
      {label}
    </a>
  );
}

function Card({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="op-card" aria-label={title}>
      <h2>
        {title}
        {count ? <small>{count}</small> : null}
      </h2>
      {children}
    </section>
  );
}

function Row({ title, meta, chip, action }: { title: string; meta?: React.ReactNode; chip?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <li className="op-row">
      <div className="op-row-main">
        <b>{title}</b>
        {meta ? <span className="op-meta">{meta}</span> : null}
      </div>
      <div className="op-row-side">
        {chip}
        {action}
      </div>
    </li>
  );
}

/** A shoot's One Page, read from its private link. The studio chooses which cards each link shows. */
export function OnePagePage() {
  const { token = "" } = useParams();
  const { data, error, loading } = useLoad<View>(`/one-page/${encodeURIComponent(token)}`, { api: publicApi });
  useEffect(() => {
    if (data) document.title = `${data.shoot.subject} · ${data.studioName}`;
  }, [data]);

  if (loading)
    return (
      <div className="op">
        <Spinner label="Loading" />
      </div>
    );
  if (error || !data) return <PublicMessage title="We couldn't find that page">The link may be incomplete or switched off. Please contact the studio directly.</PublicMessage>;
  const v = data;
  const tz = v.timezone;
  const first = v.schedule[0];
  const place = v.schedule.find((e) => e.location)?.location ?? null;
  const has = (k: string) => v.sections.includes(k);
  const money = (c: number) => formatMoney(c, v.currency ?? "USD");
  const day = (e: When) => formatDate(ms(e.startsAt), tz, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  return (
    <div className="op">
      <header className="op-bar no-print">
        {v.logo ? <img src={v.logo} alt={v.studioName} className="op-logo" /> : <span className="op-studio">{v.studioName}</span>}
        <Button size="sm" icon="note" onClick={() => window.print()}>
          Print or save as PDF
        </Button>
      </header>
      <main className="op-main">
        <section className="op-hero">
          <p className="op-eyebrow">
            {v.studioName} · {v.shoot.type}
            {v.audience === "team" ? " · Team copy" : ""}
          </p>
          <h1>{v.shoot.subject}</h1>
          {first ? (
            <p className="op-when">
              <span><Icon name="calendar" /> {day(first)}</span>
              <span><Icon name="clock" /> {first.allDay ? "All day" : `${formatTime(ms(first.startsAt), tz)} to ${formatTime(ms(first.endsAt), tz)}`}</span>
              {place ? (
                <a className="no-print" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(place)}`} target="_blank" rel="noreferrer noopener">
                  <Icon name="pin" /> {place}
                </a>
              ) : null}
            </p>
          ) : null}
        </section>

        <div className="op-grid">
          <div className="op-col">
            {has("schedule") && v.schedule.length > 0 ? (
              <Card title="Dates and places">
                <ul className="op-list">
                  {v.schedule.map((e, i) => (
                    <Row
                      key={i}
                      title={e.title || day(e)}
                      meta={
                        <>
                          {e.title ? `${day(e)} · ` : ""}
                          {e.allDay ? "All day" : `${formatTime(ms(e.startsAt), tz)} to ${formatTime(ms(e.endsAt), tz)}`}
                          {e.location ? <> · {e.location}</> : null}
                        </>
                      }
                    />
                  ))}
                </ul>
              </Card>
            ) : null}

            {has("run_sheet") && v.runSheet ? (
              <Card title="Run sheet" count={v.runSheet.length}>
                {v.runSheet.length === 0 ? (
                  <p className="op-empty">The run sheet is empty so far.</p>
                ) : (
                  <ul className="op-list">
                    {v.runSheet.map((r) => (
                      <Row
                        key={r.id}
                        title={r.title}
                        meta={
                          <>
                            {clock(r.startMinutes)}
                            {r.durationMinutes ? ` · ${lasts(r.durationMinutes)}` : ""}
                            {r.location ? ` · ${r.location}` : ""}
                            {r.notes ? <span className="op-note">{r.notes}</span> : null}
                          </>
                        }
                      />
                    ))}
                  </ul>
                )}
              </Card>
            ) : null}

            {has("contacts") && v.contacts ? (
              <Card title="People" count={v.contacts.length}>
                <ul className="op-list">
                  {v.contacts.map((c, i) => (
                    <Row
                      key={i}
                      title={c.name}
                      meta={
                        <>
                          {c.role ? <span>{c.role}</span> : null}
                          {c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : null}
                          {c.phone ? <a href={`tel:${c.phone}`}>{c.phone}</a> : null}
                        </>
                      }
                    />
                  ))}
                </ul>
              </Card>
            ) : null}

            {has("notes") && v.notes ? (
              <Card title="Notes">
                <RichText text={v.notes} />
              </Card>
            ) : null}
          </div>

          <div className="op-col">
            {has("orders") && v.orders ? (
              <Card title="Quotes and invoices" count={v.orders.length}>
                {v.orders.length === 0 ? (
                  <p className="op-empty">Nothing has been sent yet.</p>
                ) : (
                  <ul className="op-list">
                    {v.orders.map((o, i) => {
                      const st = ORDER_STATE[o.state] ?? { label: o.state, tone: "neutral" as Tone };
                      const open = o.state === "sent" || o.state === "unpaid" || o.state === "partial";
                      return (
                        <Row
                          key={i}
                          title={o.title}
                          meta={`${o.label} · ${money(o.totalCents)}${o.kind === "invoice" && o.state !== "paid" && o.balanceCents > 0 && o.balanceCents < o.totalCents ? ` · ${money(o.balanceCents)} left` : ""}`}
                          chip={<StatusChip tone={st.tone}>{o.kind === "quote" && o.state === "sent" ? "Awaiting your answer" : st.label}</StatusChip>}
                          action={<Action href={o.link} label={o.kind === "quote" && o.state === "sent" ? "Review quote" : open ? "View and pay" : "View"} done={!open} />}
                        />
                      );
                    })}
                  </ul>
                )}
              </Card>
            ) : null}

            {has("contracts") && v.contracts ? (
              <Card title="Contracts" count={v.contracts.length}>
                {v.contracts.length === 0 ? (
                  <p className="op-empty">Nothing has been sent yet.</p>
                ) : (
                  <ul className="op-list">
                    {v.contracts.map((c, i) => {
                      const signed = c.state === "signed" || c.state === "countersigned";
                      return <Row key={i} title={c.title} chip={<StatusChip tone={signed ? "ok" : "warn"}>{signed ? "Signed" : "Awaiting signature"}</StatusChip>} action={<Action href={c.link} label={signed ? "View copy" : "Review and sign"} done={signed} />} />;
                    })}
                  </ul>
                )}
              </Card>
            ) : null}

            {has("questionnaires") && v.questionnaires ? (
              <Card title="Questionnaires" count={v.questionnaires.length}>
                {v.questionnaires.length === 0 ? (
                  <p className="op-empty">Nothing has been sent yet.</p>
                ) : (
                  <ul className="op-list">
                    {v.questionnaires.map((q, i) => {
                      const done = q.status === "submitted";
                      return <Row key={i} title={q.title} chip={<StatusChip tone={done ? "ok" : "warn"}>{done ? "Answered" : "Awaiting answers"}</StatusChip>} action={<Action href={q.link} label={done ? "View answers" : "Answer now"} done={done} />} />;
                    })}
                  </ul>
                )}
              </Card>
            ) : null}

            {has("galleries") && v.galleries ? (
              <Card title="Galleries" count={v.galleries.length}>
                {v.galleries.length === 0 ? (
                  <p className="op-empty">No gallery is ready to view yet.</p>
                ) : (
                  <ul className="op-list">
                    {v.galleries.map((g, i) => (
                      <Row key={i} title={g.title} chip={<StatusChip tone="ok">Ready</StatusChip>} action={<Action href={g.link} label="Open gallery" />} />
                    ))}
                  </ul>
                )}
              </Card>
            ) : null}
          </div>
        </div>
      </main>
      <footer className="op-foot no-print">
        <a href="https://openportrait.app" target="_blank" rel="noreferrer noopener">
          Powered by OpenPortrait
        </a>
      </footer>
    </div>
  );
}
