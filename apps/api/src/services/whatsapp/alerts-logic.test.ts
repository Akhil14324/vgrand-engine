import { describe, expect, it } from "vitest";
import { leadAlertText, leadAlertValues, nextBroker, withAiDisclosure } from "./logic.js";

describe("withAiDisclosure", () => {
  it("prefixes the AI disclosure", () => {
    expect(withAiDisclosure("Hi! How can we help?", "Elite Homes")).toBe("I'm the AI assistant for Elite Homes. Hi! How can we help?");
  });
  it("leaves a greeting that already discloses AI alone", () => {
    expect(withAiDisclosure("Namaste! I'm Elite Homes' AI helper.", "Elite Homes")).toBe("Namaste! I'm Elite Homes' AI helper.");
  });
});

describe("nextBroker", () => {
  it("takes turns and wraps around", () => {
    const phones = ["911", "912", "913"];
    expect(nextBroker(phones, 0)).toEqual({ phone: "911", cursor: 1 });
    expect(nextBroker(phones, 2)).toEqual({ phone: "913", cursor: 3 });
    expect(nextBroker(phones, 3)).toEqual({ phone: "911", cursor: 1 });
  });
  it("handles no brokers", () => {
    expect(nextBroker([], 4)).toEqual({ phone: null, cursor: 4 });
  });
});

describe("lead alerts", () => {
  const base = { brand: "Elite Homes", name: "Ravi", waId: "919876543210", fields: { budget: "70-80 lakh", bhk: "3", location: "" }, lastMessage: "Site visit this Sunday?" };
  it("fills template values: name, phone, details", () => {
    const [name, phone, details] = leadAlertValues({ ...base, kind: "new" });
    expect(name).toBe("Ravi");
    expect(phone).toBe("+919876543210");
    expect(details).toContain("New enquiry.");
    expect(details).toContain("bhk: 3");
    expect(details).not.toContain("location");
  });
  it("says how long a follow-up waited, with a call link", () => {
    const t = leadAlertText({ ...base, kind: "followup", minutes: 20 });
    expect(t).toContain("FOLLOW-UP");
    expect(t).toContain("20 min");
    expect(t).toContain("https://wa.me/919876543210");
  });
  it("names an unnamed lead", () => {
    expect(leadAlertValues({ ...base, name: null, kind: "handoff" })[0]).toBe("New lead");
  });
});
