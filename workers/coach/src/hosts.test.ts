import { describe, expect, it } from "vitest";
import { routeHost } from "./hosts";

const MCP_RESOURCE = "https://encorexl.build40for40.com/mcp";
const route = (url: string) => routeHost(new Request(url), MCP_RESOURCE);

describe("routeHost", () => {
  it("leaves the app's own host and the REST API alone", () => {
    for (const url of [`${MCP_RESOURCE}`, "https://build40for40.com/day24/api/me"]) {
      const routed = route(url);
      expect(routed).toBeInstanceOf(Request);
      expect((routed as Request).url).toBe(url);
    }
  });

  it("adds the trailing slash so the page's relative links work", () => {
    const routed = route("https://build40for40.com/encorexl?ref=x") as Response;
    expect(routed.status).toBe(301);
    expect(routed.headers.get("Location")).toBe("https://build40for40.com/encorexl/?ref=x");
  });

  it("serves the landing page under /encorexl/ from the app's host", () => {
    const routed = route("https://build40for40.com/encorexl/") as Request;
    expect(routed.url).toBe("https://encorexl.build40for40.com/");
  });

  it("sends the app's routes to the app's host, where tokens are bound", () => {
    for (const path of ["/mcp", "/authorize", "/callback", "/token", "/register", "/.well-known/oauth-protected-resource/mcp"]) {
      const routed = route(`https://build40for40.com/encorexl${path}`) as Response;
      expect(routed.status).toBe(301);
      expect(routed.headers.get("Location")).toBe(`https://encorexl.build40for40.com${path}`);
    }
  });
});
