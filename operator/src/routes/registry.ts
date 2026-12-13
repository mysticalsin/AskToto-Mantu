/**
 * A small route table so feature modules can register a handler without editing `index.ts`'s dispatch
 * chain. `handleRequest` still owns auth, HMAC, CSRF and logging; `auth` on a route is documentation of
 * what the caller already checked before `matchRoute` runs; the registry does not enforce it itself, so a
 * route is only ever reachable from the surface `handleRequest` calls it from.
 */

export type RouteAuth = 'admin' | 'hmac' | 'public'

export interface RouteMatch {
  params: Record<string, string>
}

export interface RouteDef<Ctx> {
  method: string
  pattern: RegExp | string
  auth: RouteAuth
  /** Explicit opt-in for read-only ExCom viewers (`VIEWER_EMAILS`). Default false (fail closed). */
  viewerAllowed?: boolean
  handler: (request: Request, ctx: Ctx, match: RouteMatch) => Promise<Response> | Response
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const routes: RouteDef<any>[] = []

/** Register a route. Registration order matters only among patterns that could both match the same
 *  pathname (an exact string checked before a broader regex); `matchRoute` returns the first match. */
export function defineRoute<Ctx>(def: RouteDef<Ctx>): RouteDef<Ctx> {
  routes.push(def)
  return def
}

/** Test-only: drop every registered route so a suite can rebuild the table from a clean slate. */
export function clearRoutes(): void {
  routes.length = 0
}

/** Test-only: the registered table, so the RBAC matrix can prove every admin route has a row. */
export function listRoutes(): readonly RouteDef<unknown>[] {
  return routes
}

function matchPattern(pattern: RegExp | string, pathname: string): RouteMatch | null {
  if (typeof pattern === 'string') {
    return pattern === pathname ? { params: {} } : null
  }
  const m = pattern.exec(pathname)
  if (!m) return null
  return { params: { ...(m.groups ?? {}) } }
}

export function findRoute<Ctx>(request: Request): { route: RouteDef<Ctx>; match: RouteMatch } | null {
  const pathname = new URL(request.url).pathname
  for (const route of routes) {
    if (route.method !== request.method) continue
    const match = matchPattern(route.pattern, pathname)
    if (!match) continue
    return { route: route as RouteDef<Ctx>, match }
  }
  return null
}

export async function matchRoute<Ctx>(request: Request, ctx: Ctx): Promise<Response | null> {
  const found = findRoute<Ctx>(request)
  if (!found) return null
  return found.route.handler(request, ctx as Ctx, found.match)
}

/** Dispatches an authenticated admin/viewer request with fail-closed viewer RBAC (E7). */
export async function dispatchAdminRoute<Ctx extends { role: string }>(
  request: Request,
  ctx: Ctx,
  makeJson: (body: unknown, status?: number) => Response
): Promise<Response> {
  if (ctx.role === 'viewer' && request.method !== 'GET') {
    return makeJson({ ok: false, error: 'ADMIN_REQUIRED', code: 'VIEWER_FORBIDDEN' }, 403)
  }
  const found = findRoute<Ctx>(request)
  if (!found) {
    return ctx.role === 'viewer'
      ? makeJson({ ok: false, error: 'ADMIN_REQUIRED', code: 'VIEWER_FORBIDDEN' }, 403)
      : makeJson({ ok: false, error: 'not found' }, 404)
  }
  if (ctx.role === 'viewer' && !found.route.viewerAllowed) {
    return makeJson({ ok: false, error: 'ADMIN_REQUIRED', code: 'VIEWER_FORBIDDEN' }, 403)
  }
  return found.route.handler(request, ctx, found.match)
}
