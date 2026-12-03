// The app lives on one host, the one in MCP_RESOURCE (encorexl.build40for40.com). Sign-in tokens are bound to it, so
// the app's own routes only work there. build40for40.com/encorexl/ serves the same landing page with the /encorexl
// prefix dropped, and sends the app's routes to the app's host: /encorexl/mcp goes to /mcp.
// Local dev and tests use MCP_RESOURCE's own host, so they're served as they are.

const SITE_HOST = "build40for40.com";
const SITE_PREFIX = "/encorexl";

const isAppRoute = (path: string, mcpPath: string) =>
  [mcpPath, "/authorize", "/callback", "/token", "/register"].includes(path) || path.startsWith("/.well-known/");

/** A redirect, or the request to serve, rewritten onto the app's host when it came in under build40for40.com/encorexl/. */
export function routeHost(request: Request, mcpResource: string): Request | Response {
  const url = new URL(request.url);
  const home = new URL(mcpResource);
  if (url.hostname !== SITE_HOST) return request;

  // The page's links are relative, so it needs the trailing slash to find its files.
  if (url.pathname === SITE_PREFIX) return Response.redirect(`${url.origin}${SITE_PREFIX}/${url.search}`, 301);
  if (!url.pathname.startsWith(`${SITE_PREFIX}/`)) return request;

  const path = url.pathname.slice(SITE_PREFIX.length);
  if (isAppRoute(path, home.pathname)) return Response.redirect(`${home.origin}${path}${url.search}`, 301);
  return new Request(`${home.origin}${path}${url.search}`, request);
}
