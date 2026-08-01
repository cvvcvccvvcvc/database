import { buildApp } from "./app.js";

const releaseDir = process.env.GAPH_BROWSER_RELEASE;
if (releaseDir === undefined || releaseDir.trim() === "") {
  throw new Error("GAPH_BROWSER_RELEASE must point to one complete release");
}

const port = parsePort(process.env.PORT ?? "3000");
const host = process.env.HOST ?? "127.0.0.1";
const app = await buildApp({ releaseDir, logger: true });
await app.listen({ host, port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    app.close().catch((error: unknown) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`PORT must be an integer from 1 to 65535: ${value}`);
  }
  return port;
}
