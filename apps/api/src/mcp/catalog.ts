// Every route of the API, noted as it is added, so the connector can offer all of them and show what each expects.
import type { FastifyInstance, RouteOptions } from "fastify";

export interface CatalogRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  area: string;
  regexp: RegExp;
  source: () => string;
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/**
 * Not reachable through the connector: its own sign-in, what other companies call (webhooks, OAuth returns, signed
 * media links), live event streams (they never end) and static files.
 */
const BLOCKED = [
  /^\/mcp(\/|$)/, /^\/oauth(\/|$)/, /^\/\.well-known/, /^\/webhooks(\/|$)/, /\/webhook(\/|$)/, /\/callback(\/|$)/,
  /^\/social\/meta\//, /\/events$/, /\/media\//, /\/music-files\//, /\/clip-files\//, /password/i, /\*/,
  /^\/uploads\/$/, /^\/theme-assets\//,
];
export const isBlocked = (path: string) => BLOCKED.some((re) => re.test(path));

export function pathRegexp(path: string): RegExp {
  const body = path
    .split("/")
    .map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^${body}/?$`);
}

export function collectRoutes(app: FastifyInstance): CatalogRoute[] {
  const routes: CatalogRoute[] = [];
  app.addHook("onRoute", (opts: RouteOptions) => {
    for (const method of [opts.method].flat()) {
      if (!METHODS.has(method) || isBlocked(opts.url)) continue;
      routes.push({
        method: method as CatalogRoute["method"],
        path: opts.url,
        area: opts.url.split("/")[1] || "root",
        regexp: pathRegexp(opts.url),
        source: () => opts.handler.toString(),
      });
    }
  });
  return routes;
}

/** Turns what was asked for into a catalogued route and the address to call, or throws. */
export function resolveRoute(catalog: CatalogRoute[], method: string, requested: string) {
  if (!requested.startsWith("/") || requested.startsWith("//") || /\\|\.\.|%2e|%2f|%5c|#/i.test(requested)) {
    throw new Error('Give a path such as /social/calendar, without a host or "..".');
  }
  const url = new URL(`http://app.invalid${requested}`);
  const matches = catalog.filter((r) => r.method === method && r.regexp.test(url.pathname));
  // A fixed path wins over one with an id in the same place, as the router itself does.
  const route = matches.sort((a, b) => a.path.split(":").length - b.path.split(":").length)[0];
  if (!route) throw new Error(`There is no ${method} ${url.pathname} here. Use list_endpoints to find the right path.`);
  return { route, pathname: url.pathname, params: url.searchParams };
}
