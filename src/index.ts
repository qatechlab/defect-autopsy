import { loadConfig } from "./config.js";
import { createRuntime } from "./runtime.js";
import { buildApp } from "./server/app.js";

const config = loadConfig();
const rt = createRuntime(config);

await rt.store.init();
const app = await buildApp({ config, store: rt.store, metrics: rt.metrics });
rt.worker.start();
await app.listen({ port: config.PORT, host: config.HOST });

rt.log.info(
  {
    port: config.PORT,
    store: config.DATABASE_URL ? "postgres" : "memory",
    analyzer: config.ANALYZER === "heuristic" || !config.ANTHROPIC_API_KEY ? "heuristic" : config.ANTHROPIC_MODEL,
    apiAuth: Boolean(config.API_TOKEN),
  },
  "defect-autopsy listening",
);
if (!config.DATABASE_URL) rt.log.warn("DATABASE_URL is not set: using the in-memory store, data is lost on restart");
if (!config.API_TOKEN) rt.log.warn("API_TOKEN is not set: /api is open, do not expose this server publicly");

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  rt.log.info({ signal }, "shutting down");
  // Stop accepting requests, let in-flight autopsies finish, then close the pool.
  await app.close();
  await rt.worker.stop();
  await rt.store.close();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
