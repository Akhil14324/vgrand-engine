import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  crmLead: { findMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
  igAutomationEvent: { findUnique: vi.fn() },
  brand: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn() },
  whatsappNumber: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  whatsappContact: { findFirst: vi.fn() },
  crmAlertSetting: { findUnique: vi.fn() },
  whatsappTemplate: { findFirst: vi.fn() },
}));
const out = vi.hoisted(() => ({ call: vi.fn(), newLead: vi.fn(), staff: vi.fn(), ring: vi.fn() }));

vi.mock("@catgpt/db", () => ({ prisma: db, Prisma: {} }));
vi.mock("../notifications/triggers.js", () => ({ notifyCallReminder: out.call, notifyNewLead: out.newLead }));
vi.mock("../whatsapp/alerts.js", () => ({ sendStaffMessage: out.staff }));
vi.mock("../shorts/jobs.js", () => ({ enqueueJob: vi.fn(), rearmJob: vi.fn(), registerJobHandler: vi.fn() }));
vi.mock("./service.js", () => ({ crmBrand: async () => ({ id: "B1", userId: "owner", canManage: true, workspace: null }) }));
vi.mock("./voice-call.js", () => ({ voiceCallConfigured: () => true, placeReminderCall: out.ring }));

const { sweepCallReminders } = await import("./call-reminders.js");
const { alertNewLead, testAlert } = await import("./alerts.js");
const { syncLeadFromInstagram } = await import("./capture.js");

const ist = (day: string, hhmm: string) => new Date(Date.parse(`${day}T${hhmm}:00Z`) - 5.5 * 3_600_000);

describe("call reminder sweep", () => {
  const lead = (over = {}) => ({
    id: "L1",
    brandId: "B1",
    name: "Ravi",
    phone: "919000000001",
    igUsername: null,
    ownerId: "u2",
    stage: "qualified",
    followUpOn: new Date("2026-12-16T00:00:00Z"),
    followUpTime: "17:00",
    headsUpFor: null,
    callNowFor: null,
    brand: { id: "B1", name: "Infra", userId: "owner" },
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    db.crmLead.findMany.mockResolvedValue([lead()]);
    db.crmLead.updateMany.mockResolvedValue({ count: 1 });
    db.brand.findFirst.mockResolvedValue({ id: "B1" });
    db.whatsappNumber.findMany.mockResolvedValue([{ id: "N1", ownerPhone: "919111111111", brokerPhones: [] }]);
    db.whatsappContact.findFirst.mockResolvedValue(null);
    db.crmAlertSetting.findUnique.mockResolvedValue(null);
    out.ring.mockResolvedValue(undefined);
  });

  it("sends the reminder to the assigned person's own number", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ phones: { u2: "919222222222" }, voice: false });
    await sweepCallReminders(ist("2026-12-16", "15:00"));
    expect(out.staff.mock.calls.map((c) => c[1])).toEqual(["919222222222"]);
    expect(out.ring).not.toHaveBeenCalled();
  });

  it("rings the assigned person at call-now time only, when voice is on", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ phones: { u2: "919222222222" }, voice: true });
    await sweepCallReminders(ist("2026-12-16", "15:00"));
    expect(out.ring).not.toHaveBeenCalled();
    await sweepCallReminders(ist("2026-12-16", "16:52"));
    expect(out.ring).toHaveBeenCalledExactlyOnceWith("919222222222");
  });

  it("still sends the WhatsApp when the ring fails", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ phones: { u2: "919222222222" }, voice: true });
    out.ring.mockRejectedValue(new Error("no credit"));
    await sweepCallReminders(ist("2026-12-16", "16:52"));
    expect(out.staff).toHaveBeenCalledTimes(1);
  });

  it("sends the heads-up to the lead's owner and the owner's WhatsApp, once", async () => {
    await sweepCallReminders(ist("2026-12-16", "15:00"));
    expect(out.call).toHaveBeenCalledWith("L1", "u2", "heads_up", "2026-12-16", "17:00");
    expect(out.staff).toHaveBeenCalledTimes(1);
    expect(out.staff.mock.calls[0]![2]).toContain("call Ravi at 5:00 pm");
    expect(db.crmLead.updateMany.mock.calls[0]![0].data).toEqual({ headsUpFor: "2026-12-16 17:00" });
  });

  it("sends nothing when the reminder was already claimed", async () => {
    db.crmLead.updateMany.mockResolvedValue({ count: 0 });
    await sweepCallReminders(ist("2026-12-16", "16:55"));
    expect(out.call).not.toHaveBeenCalled();
    expect(out.staff).not.toHaveBeenCalled();
  });

  it("sends nothing outside the window", async () => {
    await sweepCallReminders(ist("2026-12-16", "12:00"));
    expect(db.crmLead.updateMany).not.toHaveBeenCalled();
    expect(out.call).not.toHaveBeenCalled();
  });
});

describe("new-lead alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.crmLead.findUnique.mockResolvedValue({ id: "L9", brandId: "B1", name: null, igUsername: "sita", phone: null, source: "instagram", brand: { id: "B1", name: "Infra" } });
    db.brand.findUniqueOrThrow.mockResolvedValue({ userId: "owner", workspace: { userId: "owner", members: [{ userId: "mate" }] } });
    db.whatsappNumber.findMany.mockResolvedValue([{ id: "N1", brokerPhones: ["911", "912"], alertCursor: 0 }]);
  });

  it("alerts nobody until the owner has chosen people", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue(null);
    await alertNewLead("L9");
    expect(out.newLead).not.toHaveBeenCalled();
    expect(out.staff).not.toHaveBeenCalled();
  });

  it("tells chosen members who still have access, and a broker if switched on", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ userIds: ["mate", "gone"], whatsapp: true });
    await alertNewLead("L9");
    expect(out.newLead.mock.calls.map((c) => c[0])).toEqual(["mate"]);
    expect(out.staff).toHaveBeenCalledTimes(1);
    expect(out.staff.mock.calls[0]![1]).toBe("911");
    // The approved template's order: {{1}} name, {{2}} phone, {{3}} details.
    expect(out.staff.mock.calls[0]![3]).toEqual(["@sita", "no number yet", "New Instagram lead (Infra)"]);
  });

  it("WhatsApps every chosen person with a number, and nobody unticked", async () => {
    db.brand.findUniqueOrThrow.mockResolvedValue({ userId: "owner", workspace: { userId: "owner", members: [{ userId: "mate" }, { userId: "other" }] } });
    db.crmAlertSetting.findUnique.mockResolvedValue({ userIds: ["owner", "mate"], whatsapp: false, phones: { owner: "919333", mate: "919444", other: "919555" } });
    await alertNewLead("L9");
    expect(out.staff.mock.calls.map((c) => c[1])).toEqual(["919333", "919444"]);
  });

  it("does not message a broker twice for a WhatsApp lead", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ userIds: ["mate"], whatsapp: true, phones: { mate: "911" } });
    await alertNewLead("L9", { skipWhatsapp: true });
    expect(out.staff).not.toHaveBeenCalled();
  });

  it("leaves WhatsApp to the existing broker alert for WhatsApp leads", async () => {
    db.crmAlertSetting.findUnique.mockResolvedValue({ userIds: ["mate"], whatsapp: true });
    await alertNewLead("L9", { skipWhatsapp: true });
    expect(out.newLead).toHaveBeenCalledTimes(1);
    expect(out.staff).not.toHaveBeenCalled();
  });
});

describe("Instagram capture without a keyword match", () => {
  const event = (kind: string, captureAll: boolean) => ({
    kind,
    ruleId: null,
    fromId: "p1",
    fromUsername: "sita",
    text: "nice villa",
    mediaId: null,
    occurredAt: new Date(),
    account: { externalAccountId: "me", crmRoute: { brandId: "B1", captureAll } },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    db.crmLead.findUnique.mockResolvedValue(null);
    db.crmLead.create.mockResolvedValue({ id: "L5" });
  });

  it.each(["comment", "message"])("makes a lead from a %s when capture-all is on", async (kind) => {
    db.igAutomationEvent.findUnique.mockResolvedValue(event(kind, true));
    expect(await syncLeadFromInstagram("e1")).toBe(true);
  });

  it.each(["comment", "message"])("makes no lead from a %s when keyword-only", async (kind) => {
    db.igAutomationEvent.findUnique.mockResolvedValue(event(kind, false));
    expect(await syncLeadFromInstagram("e1")).toBe(false);
    expect(db.crmLead.create).not.toHaveBeenCalled();
  });
});

describe("setup test buttons", () => {
  const run = (channel: "whatsapp" | "voice", now: number, userId = "owner") => testAlert("owner", { brandId: "B1", userId, channel }, now);

  beforeEach(() => {
    vi.clearAllMocks();
    db.crmAlertSetting.findUnique.mockResolvedValue({ phones: { owner: "919333333333" } });
    db.whatsappNumber.findMany.mockResolvedValue([{ id: "N1", brokerPhones: [] }]);
  });

  it("refuses without a saved number, or for someone outside the brand", async () => {
    expect((await run("whatsapp", 1, "stranger")).ok).toBe(false);
    expect(out.staff).not.toHaveBeenCalled();
  });

  it("says so when no WhatsApp number is connected", async () => {
    db.whatsappNumber.findMany.mockResolvedValue([]);
    expect((await run("whatsapp", 1)).message).toContain("No WhatsApp business number");
  });

  it("sends once, then holds repeated clicks for 30 seconds", async () => {
    out.staff.mockResolvedValue(true);
    expect((await run("whatsapp", 100_000)).ok).toBe(true);
    expect((await run("whatsapp", 110_000)).message).toContain("just ran");
    expect(out.staff).toHaveBeenCalledTimes(1);
  });

  it("explains an undelivered message and a failed call", async () => {
    out.staff.mockResolvedValue(false);
    expect((await run("whatsapp", 200_000)).message).toContain("24 hours");
    out.ring.mockRejectedValue(new Error("Exotel refused the call (401)"));
    expect((await run("voice", 200_000)).message).toContain("401");
  });
});
