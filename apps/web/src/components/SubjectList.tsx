import { useState } from "react";
import { Button, Field, TextInput } from "@openportrait/ui";

export interface SubjectDraft {
  name: string;
  email: string;
}

/** The people being photographed: type a name, press Enter, repeat. Email is optional and only needed to send them their own gallery. */
export function SubjectList({ value, onChange, label = "Who's being photographed?", hint }: { value: SubjectDraft[]; onChange: (v: SubjectDraft[]) => void; label?: string; hint?: string }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const add = () => {
    const n = name.trim();
    if (!n) return;
    onChange([...value, { name: n, email: email.trim() }]);
    setName("");
    setEmail("");
  };
  return (
    <div className="field subject-list">
      <span className="label">{label}</span>
      {value.length ? (
        <ul className="subject-chips" aria-label="People being photographed">
          {value.map((s, i) => (
            <li key={`${s.name}-${i}`} className="chip-row">
              <span>
                <b>{s.name}</b>
                {s.email ? <small>{s.email}</small> : null}
              </span>
              <Button size="sm" variant="ghost" className="icon" icon="x" aria-label={`Remove ${s.name}`} onClick={() => onChange(value.filter((_, j) => j !== i))} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="subject-add">
        <Field label="Name" hint={hint ?? "Press Enter to add. Add as many as you need."}>
          {(p) => (
            <TextInput
              {...p}
              autoComplete="off"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
          )}
        </Field>
        <Field label="Email" hint="Optional.">
          {(p) => (
            <TextInput
              {...p}
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
          )}
        </Field>
        <Button variant="default" onClick={add} disabled={!name.trim()}>
          Add person
        </Button>
      </div>
    </div>
  );
}
