"use client";

import { useState } from "react";
import { CRM_FIELDS, CRM_MANUAL_SOURCES, CRM_MAX_IMPORT, CRM_STAGES, csvToImportRows, type CrmMemberDto, type CrmStage } from "@catgpt/types";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { useCreateLead, useCrmAlerts, useCrmReels, useCrmInstagram, useImportLeads, useSaveCrmAlerts, useTestCrmAlert, useSetCrmInstagram } from "@/lib/crm-hooks";
import { FIELD_LABEL, SOURCE_LABEL, STAGE_LABEL, errText } from "./labels";

export function AddLeadCard({ brandId, members, onClose, onAdded }: { brandId: string; members: CrmMemberDto[]; onClose: () => void; onAdded: (id: string) => void }) {
  const create = useCreateLead();
  const empty = { name: "", phone: "", source: "call" as (typeof CRM_MANUAL_SOURCES)[number], stage: "new" as CrmStage, ownerId: "", followUpOn: "", followUpTime: "", note: "" };
  const [s, setS] = useState(empty);
  const [fields, setFields] = useState<Partial<Record<(typeof CRM_FIELDS)[number], string>>>({});
  return (
    <Card className="p-4">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(
            { brandId, ...s, ownerId: s.ownerId || null, followUpOn: s.followUpOn || null, followUpTime: s.followUpOn && s.followUpTime ? s.followUpTime : null, fields },
            { onSuccess: (r) => { toast.success("Lead added"); onAdded(r.id); }, onError: (er) => toast.error(errText(er, "Could not add the lead")) },
          );
        }}
      >
        <h3 className="text-sm font-semibold">Add a lead</h3>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <Input placeholder="Name" aria-label="Name" maxLength={120} value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} />
          <Input placeholder="Phone (10 digits get +91)" aria-label="Phone" inputMode="tel" maxLength={30} value={s.phone} onChange={(e) => setS({ ...s, phone: e.target.value })} />
          <Select value={s.source} onChange={(e) => setS({ ...s, source: e.target.value as typeof s.source })} aria-label="Source">
            {CRM_MANUAL_SOURCES.map((v) => <option key={v} value={v}>{SOURCE_LABEL[v]}</option>)}
          </Select>
          <Select value={s.stage} onChange={(e) => setS({ ...s, stage: e.target.value as CrmStage })} aria-label="Stage">
            {CRM_STAGES.map((v) => <option key={v} value={v}>{STAGE_LABEL[v]}</option>)}
          </Select>
          <Select value={s.ownerId} onChange={(e) => setS({ ...s, ownerId: e.target.value })} aria-label="Owner">
            <option value="">Unassigned</option>
            {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
          <label className="flex items-center gap-2 text-xs">
            Follow up on
            <Input type="date" value={s.followUpOn} onChange={(e) => setS({ ...s, followUpOn: e.target.value })} />
          </label>
          <label className="flex items-center gap-2 text-xs">
            Call time (optional)
            <Input type="time" disabled={!s.followUpOn} value={s.followUpTime} onChange={(e) => setS({ ...s, followUpTime: e.target.value })} />
          </label>
          {CRM_FIELDS.map((k) => (
            <Input key={k} placeholder={FIELD_LABEL[k]} aria-label={FIELD_LABEL[k]} maxLength={200} value={fields[k] ?? ""} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} />
          ))}
        </div>
        <Textarea rows={2} maxLength={2000} placeholder="First note (optional)" value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} />
        <div className="flex gap-2">
          <Button type="submit" disabled={create.isPending || (!s.name.trim() && !s.phone.trim())}>{create.isPending ? "Adding…" : "Add lead"}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </form>
    </Card>
  );
}

export function ImportLeadsCard({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const imp = useImportLeads();
  const [raw, setRaw] = useState("");
  const rows = csvToImportRows(raw);
  return (
    <Card className="space-y-2 p-4">
      <h3 className="text-sm font-semibold">Import leads from CSV</h3>
      <p className="text-xs text-muted-foreground">
        First row: column titles such as <code>name, phone, budget, bhk, location</code>. Without titles, each line is read as <code>phone, name</code>. Numbers already in the CRM only get their blank
        details filled. Importing does not subscribe anyone to WhatsApp broadcasts.
      </p>
      <Input
        type="file"
        accept=".csv,.txt,text/csv"
        aria-label="CSV file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void file.text().then(setRaw);
        }}
      />
      <Textarea rows={5} placeholder={"name,phone,budget\nRavi Kumar,9876543210,80 lakh"} value={raw} onChange={(e) => setRaw(e.target.value)} />
      {rows.length > CRM_MAX_IMPORT && <p className="text-xs text-destructive">At most {CRM_MAX_IMPORT} rows at a time. Split the file.</p>}
      <div className="flex gap-2">
        <Button
          disabled={imp.isPending || !rows.length || rows.length > CRM_MAX_IMPORT}
          onClick={() =>
            imp.mutate(
              { brandId, rows },
              {
                onSuccess: (r) => { toast.success(`${r.added} added, ${r.updated} updated, ${r.unchanged} unchanged${r.invalid ? `, ${r.invalid} invalid numbers` : ""}`); setRaw(""); onClose(); },
                onError: (e) => toast.error(errText(e, "Import failed")),
              },
            )
          }
        >
          {imp.isPending ? "Importing…" : `Import ${rows.length || ""}`}
        </Button>
        <Button variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </Card>
  );
}

export function InstagramCard({ brandId, brandName, onClose }: { brandId: string; brandName: string; onClose: () => void }) {
  const accounts = useCrmInstagram(brandId);
  const set = useSetCrmInstagram();
  const choose = (accountId: string, to: string | null) =>
    set.mutate(
      { accountId, brandId: to },
      {
        onSuccess: (r) => toast.success(to ? `Connected. ${r.added} people added from past activity.` : "Stopped adding leads from this account"),
        onError: (e) => toast.error(errText(e, "Could not change this account")),
      },
    );
  return (
    <Card className="space-y-2 p-4">
      <h3 className="text-sm font-semibold">Instagram leads</h3>
      <p className="text-xs text-muted-foreground">
        Anyone whose comment or DM matches an IG Automations rule becomes a lead of the brand you pick. Instagram gives a username, not a phone number.
      </p>
      {accounts.isError && <p className="text-xs text-destructive">{errText(accounts.error, "Could not load accounts")}</p>}
      {accounts.data?.length === 0 && <p className="text-sm text-muted-foreground">No Instagram account is connected. Connect one under IG Automations first.</p>}
      {accounts.data?.map((a) => (
        <div key={a.accountId} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">
            <b>{a.handle ? `@${a.handle.replace(/^@/, "")}` : "Instagram account"}</b>
            <span className="text-muted-foreground"> · {a.brandName ? `leads go to ${a.brandName}` : "not adding leads"}</span>
          </span>
          {a.brandId !== brandId && (
            <Button size="sm" variant="outline" disabled={set.isPending} onClick={() => choose(a.accountId, brandId)}>Send leads to {brandName}</Button>
          )}
          {a.brandName && <Button size="sm" variant="ghost" disabled={set.isPending} onClick={() => choose(a.accountId, null)}>Stop</Button>}
          {a.brandId === brandId && (
            <label className="flex w-full items-center gap-2 text-xs text-muted-foreground" title="Without this, only comments and DMs that match a keyword rule become leads">
              <input
                type="checkbox"
                checked={a.captureAll}
                disabled={set.isPending}
                onChange={(e) =>
                  set.mutate({ accountId: a.accountId, brandId, captureAll: e.target.checked }, { onError: (err) => toast.error(errText(err, "Could not change this setting")) })
                }
              />
              Add everyone who comments or sends a DM, not only keyword matches
            </label>
          )}
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
    </Card>
  );
}

/** Who is alerted when a new lead arrives. Nobody until the owner picks. */
export function AlertsCard({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const settings = useCrmAlerts(brandId);
  const save = useSaveCrmAlerts();
  const test = useTestCrmAlert();
  const runTest = (userId: string, channel: "whatsapp" | "voice") =>
    test.mutate({ brandId, userId, channel }, { onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)), onError: (e) => toast.error(errText(e, "Could not run the test")) });
  const [ids, setIds] = useState<string[]>([]);
  const [whatsapp, setWhatsapp] = useState(false);
  const [phones, setPhones] = useState<Record<string, string>>({});
  const [voice, setVoice] = useState(false);
  useEffect(() => {
    if (settings.data) {
      setIds(settings.data.userIds);
      setWhatsapp(settings.data.whatsapp);
      setPhones(settings.data.phones);
      setVoice(settings.data.voice);
    }
  }, [settings.data]);
  const toggle = (id: string) => setIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  return (
    <Card className="space-y-2 p-4">
      <h3 className="text-sm font-semibold">New-lead alerts</h3>
      <p className="text-xs text-muted-foreground">
        Tick who is told when a new lead arrives. They get an app notification, and a WhatsApp if their number is filled in. Call reminders for a lead go to the number of the person it is assigned to, ticked or not.
      </p>
      {settings.isError && <p className="text-xs text-destructive">{errText(settings.error, "Could not load alert settings")}</p>}
      {settings.data?.members.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center gap-2">
          <label className="flex w-40 items-center gap-2 text-sm">
            <input type="checkbox" checked={ids.includes(m.id)} onChange={() => toggle(m.id)} /> {m.name}
          </label>
          {settings.data?.canManage && (
            <Input type="tel" className="h-8 max-w-56" placeholder="WhatsApp number" aria-label={`WhatsApp number for ${m.name}`} value={phones[m.id] ?? ""} onChange={(e) => setPhones((cur) => ({ ...cur, [m.id]: e.target.value }))} />
          )}
          {settings.data?.canManage && settings.data.phones[m.id] && settings.data.phones[m.id] === phones[m.id] && (
            <>
              <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => runTest(m.id, "whatsapp")}>Test WhatsApp</Button>
              {settings.data.voiceAvailable && <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => runTest(m.id, "voice")}>Test call</Button>}
            </>
          )}
        </div>
      ))}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />
        Also WhatsApp a broker for Instagram leads (brokers are set on the WhatsApp page)
      </label>
      <label className={`flex items-center gap-2 text-sm ${settings.data?.voiceAvailable ? "" : "text-muted-foreground"}`}>
        <input type="checkbox" checked={voice} disabled={!settings.data?.voiceAvailable} onChange={(e) => setVoice(e.target.checked)} />
        Phone the assigned person 10 minutes before a promised call
        {settings.data && !settings.data.voiceAvailable && " (needs a calling service to be set up)"}
      </label>
      {settings.data && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          <li>{settings.data.whatsappSetup.connected ? `✅ WhatsApp number connected${settings.data.whatsappSetup.phone ? ` (${settings.data.whatsappSetup.phone})` : ""}` : "⬜ WhatsApp number not connected yet (connect it on the WhatsApp page)"}</li>
          <li>{settings.data.whatsappSetup.template === "approved" ? "✅ Alert template approved" : settings.data.whatsappSetup.template === "not_approved" ? "⬜ The selected alert template is not approved by Meta yet" : "⬜ No alert template selected (without one, WhatsApp only reaches people who messaged the number in the last 24 hours)"}</li>
          <li>{settings.data.voiceAvailable ? "✅ Calling service connected" : "⬜ Calling service (Exotel) not set up yet"}</li>
        </ul>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={save.isPending || !settings.data}
          onClick={() => save.mutate({ brandId, userIds: ids, whatsapp, phones, voice }, { onSuccess: () => toast.success("Alert settings saved"), onError: (e) => toast.error(errText(e, "Could not save")) })}
        >
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </Card>
  );
}

/** Which Instagram reels brought the most leads. */
export function ReelsCard({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const reels = useCrmReels(brandId);
  return (
    <Card className="space-y-2 p-4">
      <h3 className="text-sm font-semibold">Leads by reel</h3>
      <p className="text-xs text-muted-foreground">Counts the people whose first comment was on that reel. Leads from before reel tags existed are not included.</p>
      {reels.isError && <p className="text-xs text-destructive">{errText(reels.error, "Could not load reels")}</p>}
      {reels.data?.length === 0 && <p className="text-sm text-muted-foreground">No lead has come from a reel yet.</p>}
      {reels.data && reels.data.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted-foreground">
            <tr><th className="py-1 font-medium">Reel</th><th className="w-16 py-1 font-medium">Leads</th><th className="w-16 py-1 font-medium">Won</th></tr>
          </thead>
          <tbody>
            {reels.data.map((r) => (
              <tr key={r.mediaId} className="border-t">
                <td className="max-w-0 truncate py-1.5 pr-2">
                  {r.permalink ? <a href={r.permalink} target="_blank" rel="noreferrer" className="underline">{r.label}</a> : r.label}
                </td>
                <td className="py-1.5 font-medium">{r.leads}</td>
                <td className="py-1.5">{r.won}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
    </Card>
  );
}
