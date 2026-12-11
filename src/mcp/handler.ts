import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createStoryboardMcpServer, type McpServerDependencies } from "./server.js";

const DEFAULT_ALLOWED_HOSTNAMES: ReadonlyArray<string> = ["localhost", "127.0.0.1", "[::1]", "::1"];

export interface McpFetchHandler {
  fetch(request: Request): Promise<Response>;
}

export interface McpHandlerOptions {
  allowedHosts?: ReadonlyArray<string>;
}

function extractHostname(hostHeader: string): string | null {
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    if (
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== "" ||
      parsed.username !== ""
    ) {
      return null;
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function checkDnsRebinding(
  request: Request,
  allowedHostnames: ReadonlySet<string>,
): string | undefined {
  const hostHeader = request.headers.get("host");
  if (hostHeader !== null) {
    const hostname = extractHostname(hostHeader);
    if (hostname === null || !allowedHostnames.has(hostname)) {
      return `Disallowed Host header: ${hostHeader}`;
    }
  } else {
    const urlHostname = new URL(request.url).hostname.toLowerCase();
    if (!allowedHostnames.has(urlHostname)) {
      return `Disallowed request host: ${urlHostname}`;
    }
  }

  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    try {
      const originUrl = new URL(originHeader);
      if (
        (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") ||
        !allowedHostnames.has(originUrl.hostname.toLowerCase())
      ) {
        return `Disallowed Origin header: ${originHeader}`;
      }
    } catch {
      return `Invalid Origin header: ${originHeader}`;
    }
  }

  return undefined;
}

export function createMcpHandler(
  deps: McpServerDependencies,
  options: McpHandlerOptions = {},
): McpFetchHandler {
  const allowedHostnames = new Set(
    (options.allowedHosts ?? DEFAULT_ALLOWED_HOSTNAMES).map((host) => host.toLowerCase()),
  );

  return {
    async fetch(request: Request): Promise<Response> {
      // Enforce Host/Origin allowlist directly rather than the deprecated SDK option so
      // localhost-bound HTTP MCP servers reject DNS-rebinding and cross-origin browser attacks.
      const rejection = checkDnsRebinding(request, allowedHostnames);
      if (rejection !== undefined) {
        return new Response(JSON.stringify({ error: "FORBIDDEN", message: rejection }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }

      const server = createStoryboardMcpServer(deps);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      try {
        return await transport.handleRequest(request);
      } finally {
        await server.close();
      }
    },
  };
}

export async function startStdioMcpServer(deps: McpServerDependencies): Promise<void> {
  const server = createStoryboardMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

export interface HttpMcpServerOptions extends McpHandlerOptions {
  host?: string;
  port?: number;
}

async function readNodeRequestBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function writeWebResponse(webRes: Response, res: ServerResponse): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const body = Buffer.from(await webRes.arrayBuffer());
  res.end(body);
}

export async function startHttpMcpServer(
  deps: McpServerDependencies,
  options: HttpMcpServerOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 3100;
  const allowedHosts = options.allowedHosts ?? [...DEFAULT_ALLOWED_HOSTNAMES, host];
  const handler = createMcpHandler(deps, { allowedHosts });

  const httpServer = createServer((req, res) => {
    void (async () => {
      try {
        const reqUrl = new URL(req.url ?? "/", `http://${host}:${port}`);
        if (reqUrl.pathname !== "/mcp") {
          res.statusCode = 404;
          res.end("Not Found");
          return;
        }

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
          } else if (value !== undefined) {
            headers.set(key, value);
          }
        }

        const method = req.method ?? "GET";
        const body =
          method === "GET" || method === "HEAD" ? undefined : await readNodeRequestBody(req);
        const webRequest = new Request(reqUrl, {
          method,
          headers,
          ...(body !== undefined ? { body: new Uint8Array(body) } : {}),
        });

        const webResponse = await handler.fetch(webRequest);
        await writeWebResponse(webResponse, res);
      } catch {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("Internal Server Error");
        } else if (!res.writableEnded) {
          res.end();
        }
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    httpServer.once("error", onError);
    httpServer.listen(port, host, () => {
      httpServer.off("error", onError);
      resolve();
    });
  });

  const address = httpServer.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : port;
  return {
    url: `http://${host}:${actualPort}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
