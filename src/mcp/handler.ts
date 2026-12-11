import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createStoryboardMcpServer, type McpServerDependencies } from "./server.js";

export interface McpFetchHandler {
  fetch(request: Request): Promise<Response>;
}

export function createMcpHandler(deps: McpServerDependencies): McpFetchHandler {
  return {
    async fetch(request: Request): Promise<Response> {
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

export interface HttpMcpServerOptions {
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
  const handler = createMcpHandler(deps);

  const httpServer = createServer(async (req, res) => {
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
    const body = method === "GET" || method === "HEAD" ? undefined : await readNodeRequestBody(req);
    const webRequest = new Request(reqUrl, {
      method,
      headers,
      ...(body !== undefined ? { body: new Uint8Array(body) } : {}),
    });

    const webResponse = await handler.fetch(webRequest);
    await writeWebResponse(webResponse, res);
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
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
