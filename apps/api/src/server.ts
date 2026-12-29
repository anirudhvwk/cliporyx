import { buildApp } from "./app.js";

const host = process.env.OSC_API_HOST || "127.0.0.1";
const port = Number(process.env.OSC_API_PORT || 4010);

async function main(): Promise<void> {
  const { app } = await buildApp({
    logger: true,
    serveStaticStudio: process.env.OSC_SERVE_STUDIO === "true",
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ host, port });
}

main().catch((err) => {
  console.error("Failed to start Cliporyx API:", err);
  process.exit(1);
});
