import { EventEmitter } from "node:events";
import IORedis from "ioredis";
import type { CrmStreamEvent, GenerationEvent, NotificationStreamEvent } from "@catgpt/types";
import { env } from "../env.js";

/**
 * Per-generation channels — each SSE stream only receives its own job's
 * events instead of fanning every event out to every connected subscriber.
 */
const channel = (generationId: string) => `catgpt:gen:${generationId}`;

let pub: IORedis | null = null;
let sub: IORedis | null = null;
/** channel -> live handlers, on one shared subscriber conn. */
const subscribers = new Map<string, Set<(evt: unknown) => void>>();

/** In-process bus used when there's no Redis — inline mode is same-process. */
const localBus = new EventEmitter();
localBus.setMaxListeners(0); // one listener per open SSE stream — don't warn.

function getPublisher(): IORedis {
  // No 'error' listener => unhandled EventEmitter error => process crash when
  // Redis is down. Attach once — publishes already fail soft via .catch().
  if (!pub) {
    pub = new IORedis(env.REDIS_URL);
    pub.on("error", () => {});
  }
  return pub;
}

/**
 * One shared subscriber connection for every open SSE stream — a connection
 * per stream multiplied Redis connections by concurrent viewers. Channels are
 * SUBSCRIBEd on the first handler and UNSUBSCRIBEd when the last one leaves.
 */
function getSubscriber(): IORedis {
  if (!sub) {
    sub = new IORedis(env.REDIS_URL);
    sub.on("error", () => {});
    sub.on("message", (ch, message) => {
      const handlers = subscribers.get(ch);
      if (!handlers) return;
      let evt: unknown;
      try {
        evt = JSON.parse(message);
      } catch {
        return; // ignore malformed events
      }
      for (const handler of handlers) handler(evt);
    });
  }
  return sub;
}

/**
 * Redis pub/sub bridge between the BullMQ worker and the SSE routes — works
 * whether the worker runs inline (WORKER_INLINE=true) or as a separate process.
 * Without REDIS_URL everything is in-process anyway, so a local EventEmitter
 * carries the same events.
 */
function publish(ch: string, evt: unknown): void {
  if (!env.redisConfigured) {
    localBus.emit(ch, evt);
    return;
  }
  getPublisher()
    .publish(ch, JSON.stringify(evt))
    .catch(() => {});
}

function subscribe<T>(ch: string, handler: (evt: T) => void): () => void {
  const listener = handler as (evt: unknown) => void;
  if (!env.redisConfigured) {
    localBus.on(ch, listener);
    return () => {
      localBus.off(ch, listener);
    };
  }
  const conn = getSubscriber();
  let handlers = subscribers.get(ch);
  if (!handlers) {
    handlers = new Set();
    subscribers.set(ch, handlers);
    conn.subscribe(ch).catch(() => {});
  }
  handlers.add(listener);
  return () => {
    handlers.delete(listener);
    if (handlers.size === 0) {
      subscribers.delete(ch);
      conn.unsubscribe(ch).catch(() => {});
    }
  };
}

export function publishGenerationEvent(evt: GenerationEvent): void {
  publish(channel(evt.generationId), evt);
  // Every path that settles a turn passes through here, so this is the one
  // place that raises "your result is ready / failed" notifications.
  if (evt.status === "completed" || evt.status === "failed") {
    void import("./notifications/triggers.js")
      .then((t) => t.notifyGenerationSettled(evt.generationId))
      .catch((err) => console.error("[notifications] generation hook failed:", err));
  }
}

export function subscribeGenerationEvents(
  generationId: string,
  handler: (evt: GenerationEvent) => void,
): () => void {
  return subscribe(channel(generationId), handler);
}

/** Per-user channel: a stream only ever subscribes to its own authenticated user id. */
const userChannel = (userId: string) => `catgpt:notify:${userId}`;

export function publishUserEvent(userId: string, evt: NotificationStreamEvent): void {
  publish(userChannel(userId), evt);
}

export function subscribeUserEvents(
  userId: string,
  handler: (evt: NotificationStreamEvent) => void,
): () => void {
  return subscribe(userChannel(userId), handler);
}

/** Per-brand CRM channel: streams subscribe only after the brand's access check. */
const crmChannel = (brandId: string) => `catgpt:crm:${brandId}`;

export function publishCrmEvent(brandId: string, evt: CrmStreamEvent): void {
  publish(crmChannel(brandId), evt);
}

export function subscribeCrmEvents(brandId: string, handler: (evt: CrmStreamEvent) => void): () => void {
  return subscribe(crmChannel(brandId), handler);
}
