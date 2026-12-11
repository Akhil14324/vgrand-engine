import { beforeEach, describe, expect, it, vi } from "vitest";

/* The inbound bot against an in-memory chat: no database, WhatsApp or model is touched. */

interface Msg { id: string; numberId: string; contactId: string; direction: "in" | "out"; source: string; type: string; text: string | null; replyId: string | null; waMessageId: string | null; createdAt: Date }

const world = vi.hoisted(() => ({
  messages: [] as any[],
  number: {} as any,
  contact: {} as any,
  /** what the model was asked, turn by turn */
  asked: [] as { role: string; content: string }[][],
  reply: async (_last: string): Promise<string> => "",
  clock: 0,
}));

const matches = (m: any, where: any) =>
  Object.entries(where).every(([key, want]: [string, any]) => {
    if (want && typeof want === "object") {
      if ("gt" in want) return m[key] > want.gt;
      if ("lt" in want) return m[key] < want.lt;
      if ("not" in want) return m[key] !== want.not;
      if ("in" in want) return want.in.includes(m[key]);
    }
    return m[key] === want;
  });
const sorted = (where: any) => world.messages.filter((m) => matches(m, where)).sort((a, b) => b.createdAt - a.createdAt);

vi.mock("@catgpt/db", () => ({
  Prisma: {},
  prisma: {
    whatsappMessage: {
      findUnique: async ({ where }: any) => world.messages.find((m) => m.id === where.id) ?? null,
      findFirst: async ({ where }: any) => sorted(where)[0] ?? null,
      findMany: async ({ where, take }: any) => sorted(where).slice(0, take),
    },
    whatsappNumber: { findUnique: async () => world.number },
    whatsappContact: {
      findUnique: async () => ({ ...world.contact }),
      update: async ({ data }: any) => Object.assign(world.contact, data),
      updateMany: async () => ({ count: 0 }),
    },
    brand: { findUnique: async () => ({ name: "Sample Heights" }) },
  },
}));
const record = (source: string, text: string) =>
  world.messages.push({ id: `o${++world.clock}`, numberId: "n1", contactId: "c1", direction: "out", source, type: "text", text, replyId: null, waMessageId: null, createdAt: new Date(++world.clock * 1000) });
vi.mock("./send.js", () => ({
  sendText: async (_n: unknown, _c: unknown, text: string) => void record("bot", text),
  sendMenu: async (_n: unknown, _c: unknown, text: string) => void record("bot", `[menu] ${text}`),
  sendImage: async () => {},
}));
vi.mock("../chat.js", () => ({
  getClient: () => ({
    chat: {
      completions: {
        create: async ({ messages }: any) => {
          const turns = messages.slice(1);
          world.asked.push(turns);
          return { choices: [{ message: { content: await world.reply(turns.at(-1).content) } }] };
        },
      },
    },
  }),
}));
vi.mock("../../env.js", () => ({ env: { OPENAI_API_KEY: "test", WHATSAPP_MODEL: "test" } }));
vi.mock("../../lib/brand.js", () => ({ loadBrandContext: async () => null }));
vi.mock("../documents.js", () => ({ findScopeDocuments: async () => [], retrievePassages: async () => [] }));
vi.mock("./funnel.js", () => ({ answerLoan: async () => {}, bookVisit: async () => {}, hasUpcomingVisit: async () => true, offerVisitSlots: async () => {}, startLoanCheck: async () => {} }));
vi.mock("./alerts.js", () => ({ alertBrokers: async () => {} }));
vi.mock("./graph.js", () => ({ markReadTyping: async () => {} }));
vi.mock("../../lib/social-crypto.js", () => ({ decryptToken: () => "" }));

const { handleInbound } = await import("./bot.js");

function incoming(id: string, text: string | null, type = "text"): void {
  world.messages.push({ id, numberId: "n1", contactId: "c1", direction: "in", source: "customer", type, text, replyId: null, waMessageId: null, createdAt: new Date(++world.clock * 1000) } satisfies Msg);
}
const replies = () => world.messages.filter((m) => m.direction === "out").map((m) => m.text);
const answer = (text: string) => JSON.stringify({ reply: text, fields: {}, handoff: false, stage: null });

beforeEach(() => {
  world.messages = [];
  world.asked = [];
  world.clock = 0;
  world.number = { id: "n1", brandId: "b1", status: "active", botMode: "ai", menu: [], handoffKeywords: [], greeting: "", handoffMessage: "Our team will message you.", aiInstructions: "", nriFaq: "", loanBank: "bank", phoneNumberId: "p", accessTokenEnc: "" };
  world.contact = { id: "c1", waId: "919000000001", kind: "lead", botPaused: false, name: null, fields: {}, stage: "engaged", nri: false };
  world.reply = async (last) => answer(`re: ${last}`);
  // An earlier exchange, so the next message isn't a new conversation.
  incoming("old", "hello");
  record("bot", "Hi there");
});

describe("whatsapp bot", () => {
  it("ignores an emoji reaction", async () => {
    incoming("r", null, "reaction");
    await handleInbound("r");
    expect(replies()).toEqual(["Hi there"]);
    expect(world.contact.botPaused).toBe(false);
  });

  it("answers a message that arrives while the previous one is being answered", async () => {
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    world.reply = async (last) => {
      if (last === "2bhk?") await slow;
      return answer(`re: ${last}`);
    };
    incoming("a", "2bhk?");
    const first = handleInbound("a");
    await new Promise((r) => setTimeout(r, 10));
    incoming("b", "and parking?");
    const second = handleInbound("b");
    release();
    await Promise.all([first, second]);
    expect(replies()).toEqual(["Hi there", "re: 2bhk?", "re: and parking?"]);
    // The model saw the second question last, after its answer to the first.
    expect(world.asked[1]!.slice(-3).map((t) => t.content)).toEqual(["2bhk?", "re: 2bhk?", "and parking?"]);
  });

  it("answers once when several messages are already waiting", async () => {
    incoming("a", "2bhk?");
    incoming("b", "and parking?");
    await Promise.all([handleInbound("a"), handleInbound("b")]);
    expect(replies()).toEqual(["Hi there", "re: and parking?"]);
    expect(world.asked[0]!.map((t) => t.content)).toContain("2bhk?");
  });

  it("does not answer again when a person already replied, or on a retry after its own reply", async () => {
    incoming("a", "2bhk?");
    record("human", "Calling you now");
    await handleInbound("a");
    incoming("b", "ok");
    record("bot", "re: ok");
    await handleInbound("b", true);
    expect(world.asked).toHaveLength(0);
  });

  it("hands over instead of sending a cut-off answer", async () => {
    world.reply = async () => '{"reply":"We have 2 and 3 BHK fl';
    incoming("a", "what do you have?");
    await handleInbound("a");
    expect(replies()).toEqual(["Hi there", "Our team will message you."]);
    expect(world.contact.botPaused).toBe(true);
  });
});
