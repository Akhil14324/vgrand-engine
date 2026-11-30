"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { WA_BOT_MODES, WA_MAX_MENU, type WaBotMode, type WaMenuItem, type WaNumberDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useMissedCallToken, useSaveWaSettings, useWaTemplates } from "@/lib/whatsapp-hooks";

const MODE_HELP: Record<WaBotMode, string> = {
  off: "The bot never replies. Your team answers from the Inbox.",
  menu: "Greets with tap buttons and canned answers. Predictable; free text just shows the menu again.",
  ai: "AI answers from the brand profile and uploaded PDFs, asks qualifying questions and saves lead details.",
  hybrid: "Menu on a new chat, then AI handles anything typed. Best default.",
};
const KIND_HELP: Record<WaMenuItem["kind"], string> = { reply: "Send a text (and optional image)", link: "Send text + a link (brochure, 3D tour, website)", capture: "Start the AI lead questions", human: "Hand over to your team" };

const newId = () => Math.random().toString(36).slice(2, 8);

export function BotSettings({ number }: { number: WaNumberDto }) {
  const save = useSaveWaSettings(number.id);
  const [s, setS] = useState({
    botMode: number.botMode,
    greeting: number.greeting,
    aiInstructions: number.aiInstructions,
    menu: number.menu,
    handoffKeywords: number.handoffKeywords.join(", "),
    handoffMessage: number.handoffMessage,
    brokerPhones: number.brokerPhones.map((p) => `+${p}`).join(", "),
    alertTemplate: number.alertTemplate,
    followUpMinutes: number.followUpMinutes,
    ownerPhone: number.ownerPhone ? `+${number.ownerPhone}` : "",
    priceLakh: number.priceLakh == null ? "" : String(number.priceLakh),
    visitDays: number.visitDays,
    visitStart: number.visitStart,
    visitEnd: number.visitEnd,
    visitStepMin: number.visitStepMin,
    siteAddress: number.siteAddress,
    siteMapUrl: number.siteMapUrl,
    reminderTemplate: number.reminderTemplate,
    loanBank: number.loanBank,
    loanThreshold: number.loanThreshold,
    nriFaq: number.nriFaq,
    missedCallTemplate: number.missedCallTemplate,
  });
  const missedToken = useMissedCallToken(number.id);
  const templates = useWaTemplates(number.id);
  const approved = (templates.data ?? []).filter((t) => t.metaStatus === "approved");
  const setItem = (i: number, p: Partial<WaMenuItem>) => setS({ ...s, menu: s.menu.map((m, j) => (j === i ? { ...m, ...p } : m)) });
  const needsMenu = (s.botMode === "menu" || s.botMode === "hybrid") && s.menu.length === 0;
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold">How should the bot answer?</h3>
          <Select className="w-auto" value={s.botMode} onChange={(e) => setS({ ...s, botMode: e.target.value as WaBotMode })} aria-label="Bot mode">
            {WA_BOT_MODES.map((m) => <option key={m} value={m}>{m === "ai" ? "AI only" : m === "menu" ? "Menu only" : m === "hybrid" ? "Menu + AI" : "Off (human only)"}</option>)}
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">{MODE_HELP[s.botMode]} You can change this any time; it applies to the next message.</p>
        <label className="block text-xs font-medium">Greeting</label>
        <Textarea rows={2} placeholder="Hi! Welcome to Vgrand. How can we help you today?" value={s.greeting} onChange={(e) => setS({ ...s, greeting: e.target.value })} />
      </Card>

      {s.botMode !== "off" && s.botMode !== "menu" && (
        <Card className="space-y-2 p-4">
          <h3 className="text-sm font-semibold">AI instructions</h3>
          <p className="text-xs text-muted-foreground">It already knows the brand profile and the PDFs in the brand knowledge base (brochures, price sheets). Add rules here.</p>
          <Textarea rows={4} placeholder={"Always push a site visit. Never quote final prices, say the sales team will confirm. Reply in the customer's language."} value={s.aiInstructions} onChange={(e) => setS({ ...s, aiInstructions: e.target.value })} />
        </Card>
      )}

      {s.botMode !== "off" && s.botMode !== "ai" && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Menu ({s.menu.length}/{WA_MAX_MENU})</h3>
            <Button size="sm" variant="outline" disabled={s.menu.length >= WA_MAX_MENU} onClick={() => setS({ ...s, menu: [...s.menu, { id: newId(), title: "", kind: "reply", text: "", url: null, imageUrl: null }] })}>
              <Plus className="size-4" /> Add item
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Up to 3 items show as buttons; 4 to 10 show as a list.</p>
          {needsMenu && <p className="text-xs text-destructive">Add at least one item or the bot has nothing to show.</p>}
          {s.menu.map((m, i) => (
            <div key={m.id} className="space-y-2 rounded-md border p-3">
              <div className="flex gap-2">
                <Input maxLength={24} placeholder="Button text (max 24)" value={m.title} onChange={(e) => setItem(i, { title: e.target.value })} />
                <Select className="w-56" value={m.kind} onChange={(e) => setItem(i, { kind: e.target.value as WaMenuItem["kind"] })} aria-label="Action">
                  {(Object.keys(KIND_HELP) as WaMenuItem["kind"][]).map((k) => <option key={k} value={k}>{KIND_HELP[k]}</option>)}
                </Select>
                <Button size="icon" variant="ghost" aria-label="Remove" onClick={() => setS({ ...s, menu: s.menu.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
              </div>
              {(m.kind === "reply" || m.kind === "link") && <Textarea rows={2} placeholder="What the bot sends" value={m.text} onChange={(e) => setItem(i, { text: e.target.value })} />}
              {m.kind === "link" && <Input placeholder="https://vgrandgroup.com/…" value={m.url ?? ""} onChange={(e) => setItem(i, { url: e.target.value || null })} />}
              {(m.kind === "reply" || m.kind === "link") && <Input placeholder="Image URL (optional)" value={m.imageUrl ?? ""} onChange={(e) => setItem(i, { imageUrl: e.target.value || null })} />}
            </div>
          ))}
        </Card>
      )}

      {s.botMode !== "off" && (
        <Card className="space-y-2 p-4">
          <h3 className="text-sm font-semibold">Handing over to your team</h3>
          <p className="text-xs text-muted-foreground">Words like &quot;human&quot;, &quot;agent&quot; and &quot;call me&quot; always hand over. Add your own. Voice notes and photos hand over too, since the bot can&apos;t read them.</p>
          <Input placeholder="site visit, negotiate, loan" value={s.handoffKeywords} onChange={(e) => setS({ ...s, handoffKeywords: e.target.value })} />
          <Input placeholder="Sure, one of our team will message you here shortly." value={s.handoffMessage} onChange={(e) => setS({ ...s, handoffMessage: e.target.value })} />
        </Card>
      )}

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">Broker alerts</h3>
        <p className="text-xs text-muted-foreground">
          Every new lead, and every lead that asks for a person, alerts one broker on WhatsApp right away (taking turns). If nobody replies in the Inbox or logs a call in the CRM within the time below, a follow-up alert goes to that broker and the next one. Brokers&apos; own messages to this number never reach the bot or the CRM.
        </p>
        <Input placeholder="Broker numbers, comma separated: +91 98765 43210, +91 91234 56789" value={s.brokerPhones} onChange={(e) => setS({ ...s, brokerPhones: e.target.value })} aria-label="Broker phone numbers" />
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>Follow up after</span>
          <Input type="number" min={5} max={240} className="h-8 w-20" value={s.followUpMinutes} onChange={(e) => setS({ ...s, followUpMinutes: Number(e.target.value) || 15 })} aria-label="Follow-up minutes" />
          <span>minutes</span>
        </div>
        <Select value={s.alertTemplate} onChange={(e) => setS({ ...s, alertTemplate: e.target.value })} aria-label="Alert template">
          <option value="">No alert template</option>
          {approved.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
        </Select>
        <p className="text-xs text-muted-foreground">
          WhatsApp only allows free text to someone who messaged this number in the last 24 hours. Ask each broker to send &quot;hi&quot; once a day, or create an approved Utility template with {"{{1}}"} lead name, {"{{2}}"} phone, {"{{3}}"} details and pick it here.
        </p>
      </Card>

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">Hot leads and the weekly report</h3>
        <p className="text-xs text-muted-foreground">
          Every lead gets a score out of 100 from what the bot learns (budget fit, timeline, own use, 3BHK, location). When a lead turns hot (70+ and the budget fits), your phone gets an alert once. The Monday 9 AM report goes to the same number.
        </p>
        <Input placeholder="Your WhatsApp number: +91 98765 43210" value={s.ownerPhone} onChange={(e) => setS({ ...s, ownerPhone: e.target.value })} aria-label="Owner phone" />
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>Flat price, for budget fit only (lakh)</span>
          <Input type="number" min={1} className="h-8 w-28" value={s.priceLakh} onChange={(e) => setS({ ...s, priceLakh: e.target.value })} aria-label="Internal price in lakh" />
        </div>
        <p className="text-xs text-muted-foreground">🔒 Kept internal: it is only compared with the budget a lead gives. It is never sent to the AI and never shown to a customer.</p>
      </Card>

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">Home-loan eligibility check</h3>
        <p className="text-xs text-muted-foreground">
          When someone asks about a loan or EMI, the bot runs a 5-tap check (job, monthly income, current EMIs, age, co-applicant). It scores out of 100 and says &quot;looks eligible&quot; at or above the pass mark; below it, it suggests a co-applicant and a broker calls. It never shows loan amounts, EMIs, interest rates or prices, and always says the bank decides. Eligible leads are offered a site visit.
        </p>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>Bank</span>
          <Input className="h-8 w-28" value={s.loanBank} onChange={(e) => setS({ ...s, loanBank: e.target.value })} aria-label="Bank" />
          <span>Pass mark</span>
          <Input type="number" min={0} max={100} className="h-8 w-20" value={s.loanThreshold} onChange={(e) => setS({ ...s, loanThreshold: Number(e.target.value) || 0 })} aria-label="Pass mark" />
          <span className="text-muted-foreground">/100 (35 lets most buyers pass)</span>
        </div>
      </Card>

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">NRI buyers</h3>
        <p className="text-xs text-muted-foreground">
          Leads with a non-Indian number, or who say they live abroad, get English replies and a live video walkthrough instead of a site visit. For NRI questions the bot answers only from what you write here; anything else goes to your team.
        </p>
        <Textarea rows={5} placeholder={"Power of attorney: ...\nNRI home loans: ...\nRegistration without travelling: ..."} value={s.nriFaq} onChange={(e) => setS({ ...s, nriFaq: e.target.value })} aria-label="Approved NRI answers" />
      </Card>

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">Missed-call number</h3>
        <p className="text-xs text-muted-foreground">
          Get a missed-call number from a call provider (Exotel, MyOperator, Knowlarity...) and set the link below as its missed-call webhook. Each missed call sends your approved template on WhatsApp ({"{{1}}"} = brand name), adds the lead to the CRM and alerts a broker to call back.
        </p>
        {number.missedCallUrl ? (
          <div className="flex items-center gap-2">
            <Input readOnly value={number.missedCallUrl} className="h-8 font-mono text-[11px]" aria-label="Missed-call webhook URL" />
            <Button size="sm" variant="outline" onClick={() => void navigator.clipboard?.writeText(number.missedCallUrl!).then(() => toast.success("Copied"))}>Copy</Button>
            <Button size="sm" variant="ghost" disabled={missedToken.isPending} onClick={() => missedToken.mutate(undefined, { onSuccess: () => toast.success("New link made. Update it at your call provider.") })}>New link</Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" disabled={missedToken.isPending} onClick={() => missedToken.mutate(undefined, { onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not create the link") })}>Create webhook link</Button>
        )}
        <Select value={s.missedCallTemplate} onChange={(e) => setS({ ...s, missedCallTemplate: e.target.value })} aria-label="Missed-call template">
          <option value="">No missed-call template (broker calls back only)</option>
          {approved.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
        </Select>
      </Card>

      <Card className="space-y-2 p-4">
        <h3 className="text-sm font-semibold">Site visits</h3>
        <p className="text-xs text-muted-foreground">
          When a lead agrees to visit, the bot sends the free times below to tap. Booking confirms with the address, alerts the broker and you, reminds the lead the day before and that morning, and asks your team afterwards whether they came. A no-show gets new times automatically.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => {
            const on = s.visitDays.includes(i);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                onClick={() => setS({ ...s, visitDays: on ? s.visitDays.filter((x) => x !== i) : [...s.visitDays, i].sort() })}
                className={on ? "rounded-full border border-primary bg-primary/10 px-3 py-1 text-xs font-semibold" : "rounded-full border px-3 py-1 text-xs text-muted-foreground"}
              >
                {d}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>From</span>
          <Input type="time" className="h-8 w-28" value={s.visitStart} onChange={(e) => setS({ ...s, visitStart: e.target.value })} aria-label="Visits start" />
          <span>to</span>
          <Input type="time" className="h-8 w-28" value={s.visitEnd} onChange={(e) => setS({ ...s, visitEnd: e.target.value })} aria-label="Visits end" />
          <span>every</span>
          <Input type="number" min={15} max={240} className="h-8 w-20" value={s.visitStepMin} onChange={(e) => setS({ ...s, visitStepMin: Number(e.target.value) || 60 })} aria-label="Slot minutes" />
          <span>min</span>
        </div>
        <Input placeholder="Site address, e.g. Elite Homes, Kurnool Road, Ongole" value={s.siteAddress} onChange={(e) => setS({ ...s, siteAddress: e.target.value })} />
        <Input placeholder="Google Maps link" value={s.siteMapUrl} onChange={(e) => setS({ ...s, siteMapUrl: e.target.value })} />
        <Select value={s.reminderTemplate} onChange={(e) => setS({ ...s, reminderTemplate: e.target.value })} aria-label="Reminder template">
          <option value="">No reminder template</option>
          {approved.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
        </Select>
        <p className="text-xs text-muted-foreground">
          The day-before reminder is usually outside WhatsApp&apos;s 24-hour window, so it needs an approved Utility template with {"{{1}}"} name, {"{{2}}"} visit time, {"{{3}}"} address. Without one, the broker is asked to call instead.
        </p>
      </Card>

      <Button
        disabled={save.isPending || needsMenu || s.menu.some((m) => !m.title.trim())}
        onClick={() =>
          save.mutate(
            {
              ...s,
              handoffKeywords: s.handoffKeywords.split(",").map((k) => k.trim()).filter(Boolean),
              brokerPhones: s.brokerPhones.split(",").map((k) => k.trim()).filter(Boolean),
              priceLakh: s.priceLakh.trim() ? Number(s.priceLakh) : null,
            },
            { onSuccess: () => toast.success("Bot settings saved"), onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not save") },
          )
        }
      >
        {save.isPending ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
