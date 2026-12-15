import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  calendarDayPostSchema,
  calendarFillSchema,
  postingWeekQuerySchema,
  savePostingTrackerSchema,
  type CalendarDayPostDto,
  type CalendarPlanItemDto,
  type HolidayDto,
  type PostingWeekDto,
} from "@catgpt/types";
import { badRequest, parseBody } from "../lib/errors.js";
import {
  createDayPost,
  fillCalendar,
  listHolidays,
  listPlanItems,
  approveGenerationForCalendar,
  regenerateCampaignPost,
} from "../services/social-calendar.js";
import { getPostingWeek, savePostingTracker } from "../services/posting-tracker.js";

const rangeQuery = z.object({ from: z.string().datetime(), to: z.string().datetime() });
const ymdRange = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export async function socialCalendarRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/social/holidays", async (req): Promise<{ items: HolidayDto[] }> => {
    const q = parseBody(ymdRange, req.query);
    if (q.to < q.from || new Date(q.to).getTime() - new Date(q.from).getTime() > 93 * 86_400_000) {
      throw badRequest("Invalid date range");
    }
    return { items: await listHolidays(q.from, q.to) };
  });

  /** Daily posting tracker: one week of what actually went out on Instagram. */
  app.get("/social/posting-tracker", async (req): Promise<PostingWeekDto> => {
    return getPostingWeek(req.userId, parseBody(postingWeekQuerySchema, req.query));
  });

  app.put("/social/posting-tracker", async (req) => {
    return savePostingTracker(req.userId, parseBody(savePostingTrackerSchema, req.body));
  });

  app.get("/social/calendar-plan", async (req): Promise<{ items: CalendarPlanItemDto[] }> => {
    const q = parseBody(rangeQuery, req.query);
    return { items: await listPlanItems(req.userId, new Date(q.from), new Date(q.to)) };
  });

  // Each call starts a paid image generation / model call, so keep them tight.
  const limit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

  app.post("/social/calendar/day-post", limit, async (req, reply): Promise<CalendarDayPostDto> => {
    const body = parseBody(calendarDayPostSchema, req.body);
    return reply.code(201).send(await createDayPost(req.userId, body));
  });

  app.post("/social/calendar/posts/:id/regenerate", limit, async (req, reply) => {
    const { id } = parseBody(z.object({ id: z.string().uuid() }), req.params);
    const { comment } = parseBody(z.object({ comment: z.string().trim().min(1).max(1000) }), req.body);
    return reply.code(202).send(await regenerateCampaignPost(req.userId, id, comment));
  });

  /** "Approve for socials": park a finished image on the calendar until it is scheduled. */
  app.post("/generations/:id/calendar-approve", async (req, reply) => {
    const { id } = parseBody(z.object({ id: z.string().uuid() }), req.params);
    return reply.code(201).send(await approveGenerationForCalendar(req.userId, id));
  });

  app.post("/social/calendar/fill", limit, async (req, reply) => {
    const body = parseBody(calendarFillSchema, req.body);
    return reply.code(201).send(await fillCalendar(req.userId, body));
  });
}
