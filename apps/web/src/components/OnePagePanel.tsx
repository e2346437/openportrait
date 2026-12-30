import { useState } from "react";
import { Button, Callout, CopyValue, Panel, Switch, useToast } from "@openportrait/ui";
import { api } from "../lib/api.js";
import { useLoad } from "../lib/useLoad.js";

type Audience = "client" | "team";
interface Side { on: boolean; link: string | null; sections: string[] }
interface Settings { client: Side; team: Side; sections: Array<{ key: string; label: string }> }

const COPY: Record<Audience, { title: string; blurb: string }> = {
  client: { title: "Client link", blurb: "For the people booking you. Shows their status with buttons to sign, answer, pay and view." },
  team: { title: "Team link", blurb: "For a second shooter or assistant. Read-only, and never carries the client's private links." },
};

/** One link per audience, switched on per shoot, each with its own list of cards. */
export function OnePagePanel({ shootId }: { shootId: string }) {
  const toast = useToast();
  const { data, error, setData } = useLoad<Settings>(`/shoots/${shootId}/one-page`);
  const [busy, setBusy] = useState<string | null>(null);

  const save = async (audience: Audience, body: Record<string, unknown>, done?: string) => {
    setBusy(audience);
    try {
      setData(await api<Settings>(`/shoots/${shootId}/one-page/${audience}`, { method: "PUT", body }));
      if (done) toast(done);
    } catch (err) {
      toast(err instanceof Error ? err.message : "That didn't save.", "bad");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel title="One Page" description="A single page that gathers this shoot. Each link is private and read-only.">
      {error ? <Callout tone="bad" title="Couldn't load the One Page settings">{error}</Callout> : null}
      {!data && !error ? <div className="skeleton" style={{ height: 120 }} aria-busy="true" /> : null}
      {data ? (
        <div className="op-admin">
          {(["client", "team"] as const).map((a) => {
            const side = data[a];
            // Without a public address set up the server can only give the path; make it whole for pasting.
            const full = side.link ? (side.link.startsWith("/") ? `${window.location.origin}${side.link}` : side.link) : null;
            return (
              <div key={a} className="op-admin-side">
                <div className="op-admin-head">
                  <div>
                    <b>{COPY[a].title}</b>
                    <p className="hint">{COPY[a].blurb}</p>
                  </div>
                  <Switch label={`${COPY[a].title} on`} checked={side.on} disabled={busy === a} onChange={(on) => void save(a, { on }, on ? "Link is on" : "Link is off")} />
                </div>
                {side.on && full ? (
                  <>
                    <CopyValue value={full} label="One Page link" />
                    <div className="form-actions" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
                      <a className="btn sm" href={full} target="_blank" rel="noreferrer noopener">
                        Open
                      </a>
                      <Button size="sm" variant="ghost" loading={busy === a} onClick={() => { if (window.confirm("Make a new address? The current link will stop working for anyone who has it.")) void save(a, { regenerate: true }, "New address made"); }}>
                        Make a new address
                      </Button>
                    </div>
                  </>
                ) : null}
                <fieldset className="op-admin-sections" disabled={busy === a}>
                  <legend>Shows</legend>
                  {data.sections.map((s) => (
                    <label key={s.key} className="check-inline">
                      <input type="checkbox" checked={side.sections.includes(s.key)} onChange={(e) => void save(a, { sections: e.target.checked ? [...side.sections, s.key] : side.sections.filter((x) => x !== s.key) })} />
                      {s.label}
                    </label>
                  ))}
                </fieldset>
              </div>
            );
          })}
        </div>
      ) : null}
    </Panel>
  );
}
