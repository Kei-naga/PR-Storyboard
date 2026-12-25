import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  createPinnedChanges,
  createStoryboardMcpServer,
  type McpServerDependencies,
} from "./server.js";

const DEFAULT_ALLOWED_HOSTNAMES: ReadonlyArray<string> = ["localhost", "127.0.0.1", "[::1]", "::1"];
const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024;

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds maximum allowed size of ${maxBytes} bytes.`);
    this.name = "PayloadTooLargeError";
  }
}

export interface McpFetchHandler {
  fetch(request: Request): Promise<Response>;
}

export interface McpHandlerOptions {
  allowedHosts?: ReadonlyArray<string>;
  allowedOrigins?: ReadonlyArray<string>;
}

function parseHostHeaderUrl(hostHeader: string, protocol: string): URL | null {
  try {
    const parsed = new URL(`${protocol}//${hostHeader.trim()}`);
    if (
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== "" ||
      parsed.username !== ""
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function checkDnsRebindingHeaders(
  headers: Headers,
  requestUrl: string | URL,
  allowedHostnames: ReadonlySet<string>,
  allowedOrigins?: ReadonlySet<string>,
): string | undefined {
  const parsedReqUrl = requestUrl instanceof URL ? requestUrl : new URL(requestUrl);
  const hostHeader = headers.get("host");
  let expectedOrigin: string;
  if (hostHeader !== null) {
    const hostUrl = parseHostHeaderUrl(hostHeader, parsedReqUrl.protocol);
    if (hostUrl === null || !allowedHostnames.has(hostUrl.hostname.toLowerCase())) {
      return `Disallowed Host header: ${hostHeader}`;
    }
    expectedOrigin = hostUrl.origin;
  } else {
    const urlHostname = parsedReqUrl.hostname.toLowerCase();
    if (!allowedHostnames.has(urlHostname)) {
      return `Disallowed request host: ${urlHostname}`;
    }
    expectedOrigin = parsedReqUrl.origin;
  }

  const originHeader = headers.get("origin");
  if (originHeader !== null) {
    try {
      const originUrl = new URL(originHeader);
      const originMatches =
        originUrl.origin === expectedOrigin || allowedOrigins?.has(originUrl.origin) === true;
      if (!originMatches) {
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
  const allowedOrigins =
    options.allowedOrigins !== undefined
      ? new Set(options.allowedOrigins.map((origin) => new URL(origin).origin))
      : undefined;

  const changes = createPinnedChanges(deps);

  return {
    async fetch(request: Request): Promise<Response> {
      // Enforce Host/Origin allowlist directly rather than the deprecated SDK option so
      // localhost-bound HTTP MCP servers reject DNS-rebinding and cross-origin browser attacks.
      const rejection = checkDnsRebindingHeaders(
        request.headers,
        request.url,
        allowedHostnames,
        allowedOrigins,
      );
      if (rejection !== undefined) {
        return new Response(JSON.stringify({ error: "FORBIDDEN", message: rejection }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }

      const server = createStoryboardMcpServer(deps, changes);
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
  maxBodyBytes?: number;
}

async function readNodeRequestBody(req: IncomingMessage, maxBodyBytes: number): Promise<Buffer> {
  const declaredLength = req.headers["content-length"];
  if (typeof declaredLength === "string") {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
  }
  const chunks: Array<Buffer> = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buf.byteLength;
    if (totalBytes > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
    chunks.push(buf);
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

function formatUrlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export async function startHttpMcpServer(
  deps: McpServerDependencies,
  options: HttpMcpServerOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const host = options.host ?? "127.0.0.1";
  const urlHost = formatUrlHost(host);
  const port = options.port ?? 3100;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new RangeError("maxBodyBytes must be a positive integer.");
  }
  const allowedHosts = options.allowedHosts ?? [...DEFAULT_ALLOWED_HOSTNAMES, host, urlHost];
  const allowedHostnames = new Set(allowedHosts.map((entry) => entry.toLowerCase()));
  const allowedOrigins =
    options.allowedOrigins !== undefined
      ? new Set(options.allowedOrigins.map((origin) => new URL(origin).origin))
      : undefined;
  const handler = createMcpHandler(deps, {
    allowedHosts,
    ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
  });

  let boundPort = port;
  const httpServer = createServer((req, res) => {
    void (async () => {
      try {
        const reqUrl = new URL(req.url ?? "/", `http://${urlHost}:${boundPort}`);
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

        // Check Host/Origin BEFORE reading the body so unauthorized or cross-origin
        // requests are rejected immediately without buffering request payloads.
        const rejection = checkDnsRebindingHeaders(
          headers,
          reqUrl,
          allowedHostnames,
          allowedOrigins,
        );
        if (rejection !== undefined) {
          res.statusCode = 403;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: "FORBIDDEN", message: rejection }));
          return;
        }

        const method = req.method ?? "GET";
        const body =
          method === "GET" || method === "HEAD"
            ? undefined
            : await readNodeRequestBody(req, maxBodyBytes);
        const webRequest = new Request(reqUrl, {
          method,
          headers,
          ...(body !== undefined ? { body: new Uint8Array(body) } : {}),
        });

        const webResponse = await handler.fetch(webRequest);
        await writeWebResponse(webResponse, res);
      } catch (error) {
        if (!res.headersSent) {
          if (error instanceof PayloadTooLargeError) {
            res.statusCode = 413;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ error: "PAYLOAD_TOO_LARGE", message: error.message }));
          } else {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Internal Server Error");
          }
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
  boundPort = actualPort;
  return {
    url: `http://${urlHost}:${actualPort}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
