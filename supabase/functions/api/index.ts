import { Hono } from "jsr:@hono/hono";
import { cors } from "jsr:@hono/hono/cors";
import { logger } from "jsr:@hono/hono/logger";
import { swaggerUI } from "npm:@hono/swagger-ui@0.5.2";
import { buildRequestContext } from "../_shared/auth.ts";
import { errorPayload } from "../_shared/errors.ts";
import type { AppVariables } from "./helpers.ts";
import { registerManagementRoutes } from "./management-routes.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import { registerPublicRoutes } from "./public-routes.ts";
import { registerUserRoutes } from "./user-routes.ts";

const app = new Hono();
const apiApp = new Hono<{ Variables: AppVariables }>();

app.use(
  "*",
  cors({
    origin: "*",
    allowHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "X-Cron-Secret"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    exposeHeaders: ["Content-Length"],
    maxAge: 86400,
  }),
);

app.use("*", logger());

apiApp.get("/openapi.json", (c) => {
  const url = new URL(c.req.url);
  const serverUrl = `${url.origin}${url.pathname.replace(/\/openapi\.json$/, "")}`;
  return c.json(buildOpenApiDocument(serverUrl));
});

apiApp.get("/docs", swaggerUI({ url: "./openapi.json" }));

apiApp.use("*", async (c, next) => {
  const requestContext = await buildRequestContext(c.req.raw);
  c.set("requestContext", requestContext);
  await next();
});

registerPublicRoutes(apiApp);
registerUserRoutes(apiApp);
registerManagementRoutes(apiApp);

app.route("/", apiApp);
app.route("/api", apiApp);
app.route("/functions/v1/api", apiApp);

app.onError((error, c) => {
  const payload = errorPayload(error);
  return c.json(payload.body, payload.status);
});

Deno.serve(app.fetch);
