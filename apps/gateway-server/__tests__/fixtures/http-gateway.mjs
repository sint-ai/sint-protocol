// Isolate production clients in a disposable process. Only bind loopback.
import { serve } from "@hono/node-server";
import { loadConfig } from "../../dist/config.js";
import { createApp, createPersistentContext } from "../../dist/server.js";

const config = loadConfig();
const context = await createPersistentContext(config, process.env.TEST_NAMESPACE);
const app = createApp(context, config);
serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, ({ port }) => {
  process.send(port);
});
process.on("disconnect", () => process.exit(0));
