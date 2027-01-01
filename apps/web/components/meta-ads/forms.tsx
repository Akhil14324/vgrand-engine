"use client";

import { useState } from "react";
import type { MetaAdGoal, MetaAdsAccountDto } from "@catgpt/types";
import { currencyFactor } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useBrands } from "@/lib/hooks";
import { useAdsAction } from "@/lib/meta-ads-hooks";

export const errText = (e: unknown) => (e instanceof ApiRequestError ? e.message : "Something went wrong");

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block space-y-1 text-xs text-muted-foreground">
    <span>{label}</span>
    {children}
  </label>
);

export function ConnectForm({ onDone }: { onDone?: () => void }) {
  const brands = useBrands();
  const action = useAdsAction();
  const [f, set] = useState({ brandId: "", adAccountId: "", accessToken: "", pageId: "", instagramUserId: "" });
  const brandId = f.brandId || brands.data?.[0]?.id || "";
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value });
  return (
    <Card className="max-w-xl space-y-3 p-4">
      <h2 className="text-sm font-semibold">Connect a Meta ad account</h2>
      <p className="text-xs text-muted-foreground">
        Create a System User token in Meta Business Settings with <b>ads_read</b> and <b>ads_management</b>. It is stored encrypted and never shown again.
      </p>
      <Field label="Brand">
        <Select value={brandId} onChange={on("brandId")}>
          {brands.data?.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </Select>
      </Field>
      <Field label="Ad account id"><Input value={f.adAccountId} onChange={on("adAccountId")} placeholder="1234567890" /></Field>
      <Field label="Access token"><Input type="password" autoComplete="off" value={f.accessToken} onChange={on("accessToken")} /></Field>
      <Field label="Facebook Page id (needed to create ads)"><Input value={f.pageId} onChange={on("pageId")} /></Field>
      <Field label="Instagram account id (optional)"><Input value={f.instagramUserId} onChange={on("instagramUserId")} /></Field>
      <Button
        disabled={!brandId || !f.adAccountId || !f.accessToken || action.isPending}
        onClick={() =>
          action.mutate(
            { path: "/meta-ads/accounts", json: { brandId, adAccountId: f.adAccountId.trim(), accessToken: f.accessToken.trim(), pageId: f.pageId.trim() || undefined, instagramUserId: f.instagramUserId.trim() || undefined } },
            { onSuccess: () => { toast.success("Connected"); onDone?.(); }, onError: (e) => toast.error(errText(e)) },
          )
        }
      >
        {action.isPending ? "Checking…" : "Connect"}
      </Button>
    </Card>
  );
}

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

export function CreateForm({ account, onDone }: { account: MetaAdsAccountDto; onDone: () => void }) {
  const action = useAdsAction();
  const [image, setImage] = useState<File | null>(null);
  const [f, set] = useState({
    name: "", goal: "whatsapp" as MetaAdGoal, budget: "", message: "", headline: "", link: "", leadFormId: "",
    place: "country", lat: "", lng: "", radius: "25", ageMin: "18", ageMax: "65", gender: "all", housing: "yes-no", end: "",
  });
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => set({ ...f, [k]: e.target.value });

  async function submit() {
    if (!image) return toast.error("Choose an image");
    if (image.size > 8 * 1024 * 1024) return toast.error("Image must be under 8 MB");
    action.mutate(
      {
        path: `/meta-ads/${account.brandId}/campaigns`,
        json: {
          name: f.name,
          goal: f.goal,
          dailyBudgetMinor: Math.round(Number(f.budget) * currencyFactor(account.currency)),
          area: f.place === "circle" ? { latitude: Number(f.lat), longitude: Number(f.lng), radiusKm: Number(f.radius) } : undefined,
          ageMin: Number(f.ageMin),
          ageMax: Number(f.ageMax),
          gender: f.gender,
          housing: f.housing === "yes",
          endTime: f.end ? new Date(f.end).toISOString() : undefined,
          message: f.message,
          headline: f.headline || undefined,
          link: f.goal === "traffic" ? f.link : undefined,
          leadFormId: f.goal === "lead_form" ? f.leadFormId : undefined,
          imageBase64: await readBase64(image),
        },
      },
      { onSuccess: () => { toast.success("Created, paused. Waiting for approval."); onDone(); }, onError: (e) => toast.error(errText(e)) },
    );
  }

  return (
    <Card className="max-w-xl space-y-3 p-4">
      <h2 className="text-sm font-semibold">New campaign (created paused)</h2>
      <Field label="Name"><Input value={f.name} onChange={on("name")} /></Field>
      <Field label="Goal">
        <Select value={f.goal} onChange={on("goal")}>
          <option value="whatsapp">WhatsApp chats</option>
          <option value="lead_form">Lead form</option>
          <option value="traffic">Website visits</option>
        </Select>
      </Field>
      {f.goal === "traffic" && <Field label="Website link"><Input value={f.link} onChange={on("link")} placeholder="https://" /></Field>}
      {f.goal === "lead_form" && <Field label="Lead form id (from Meta)"><Input value={f.leadFormId} onChange={on("leadFormId")} /></Field>}
      <Field label={`Daily budget (${account.currency})`}><Input type="number" min="1" value={f.budget} onChange={on("budget")} /></Field>
      <Field label="Image (JPG or PNG)"><Input type="file" accept="image/jpeg,image/png" onChange={(e) => setImage(e.target.files?.[0] ?? null)} /></Field>
      <Field label="Ad text"><Textarea rows={3} value={f.message} onChange={on("message")} /></Field>
      <Field label="Headline (optional)"><Input value={f.headline} onChange={on("headline")} /></Field>
      <Field label="Where to show">
        <Select value={f.place} onChange={on("place")}>
          <option value="country">All of India</option>
          <option value="circle">Around a location</option>
        </Select>
      </Field>
      {f.place === "circle" && (
        <div className="grid grid-cols-3 gap-2">
          <Field label="Latitude"><Input value={f.lat} onChange={on("lat")} /></Field>
          <Field label="Longitude"><Input value={f.lng} onChange={on("lng")} /></Field>
          <Field label="Radius (km)"><Input type="number" value={f.radius} onChange={on("radius")} /></Field>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        <Field label="Age from"><Input type="number" value={f.ageMin} onChange={on("ageMin")} /></Field>
        <Field label="Age to"><Input type="number" value={f.ageMax} onChange={on("ageMax")} /></Field>
        <Field label="Gender">
          <Select value={f.gender} onChange={on("gender")}>
            <option value="all">All</option>
            <option value="male">Men</option>
            <option value="female">Women</option>
          </Select>
        </Field>
      </div>
      <Field label="Meta special ad category">
        <Select value={f.housing} onChange={on("housing")}>
          <option value="yes-no">None</option>
          <option value="yes">Housing (ignores age and gender)</option>
        </Select>
      </Field>
      <Field label="End (optional)"><Input type="datetime-local" value={f.end} onChange={on("end")} /></Field>
      <div className="flex gap-2">
        <Button disabled={!f.name || !f.budget || !f.message || action.isPending} onClick={() => void submit()}>
          {action.isPending ? "Creating…" : "Create paused"}
        </Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </Card>
  );
}
