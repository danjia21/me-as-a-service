import { readFileSync } from "node:fs";
import { loadProfile } from "./server/profile.ts";
import { resolve, dirname } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  if (env.PROFILE_DIR !== undefined) process.env.PROFILE_DIR = env.PROFILE_DIR;
  const profile = loadProfile();
  return {
    resolve: {
      dedupe: ["three"],
      alias: {
        "@portrait": profile.portrait ?? resolve("src/avatars/default.webp"),
        "@renderer": profile.renderer ?? resolve("src/avatars/default.ts"),
      },
    },

    server: {
      fs: {
        allow: [
          process.cwd(),
          ...(profile.renderer ? [dirname(profile.renderer)] : []),
          ...(profile.portrait ? [profile.portrait] : []),
        ],
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/knowledge/**",
          "**/instructions.md",
          "**/profile.yaml",
        ],
      },
      host: "localhost",
      port: 3000,
      strictPort: true,
    },
    plugins: [
      react(),
      {
        name: "project-license",
        generateBundle() {
          this.emitFile({
            type: "asset",
            fileName: "LICENSE.txt",
            source: readFileSync("LICENSE", "utf8"),
          });
        },
      },
      {
        name: "meeting-api",
        async configureServer(server) {
          const { build } = await import("./server/app.ts");
          const { provider } = await import("./server/agent.ts");
          const { settings } = await import("./server/limits.ts");

          if (!env.OPENAI_API_KEY) throw Error("Set OPENAI_API_KEY");
          const app = build(
            settings({ ...env, PUBLIC_ORIGIN: "http://localhost:3000" }),
            provider(env.OPENAI_API_KEY),
            false,
          );
          await app.ready();
          server.httpServer?.on("upgrade", (req, socket, head) => {
            if (req.url === "/voice/live" && env.HOSTED_VOICE === "true")
              app.server.emit("upgrade", req, socket, head);
          });
          server.httpServer?.once("close", () => void app.close());
          server.middlewares.use((req, res, next) => {
            if (
              /^\/(meeting-config\.json|health|agent|voice)([/?]|$)/.test(
                req.url ?? "",
              )
            )
              app.server.emit("request", req, res);
            else next();
          });
        },
      },
    ],
  };
});
