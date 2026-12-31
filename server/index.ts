import { build } from "./app.ts";
import { settings } from "./limits.ts";
import { provider } from "./agent.ts";
const key = process.env.OPENAI_API_KEY;
if (!key) throw Error("Set OPENAI_API_KEY");
const app = build(settings(process.env), provider(key));
await app.listen({
  host: process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
});
console.info("Meeting server ready");
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => void app.close());
