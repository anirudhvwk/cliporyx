import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = Number(process.env.OSC_API_PORT || 4010);
const origin = `http://127.0.0.1:${port}`;
async function portAvailable() {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}
async function identify() {
  try {
    const health = await fetch(origin + "/api/v1/health", {signal: AbortSignal.timeout(3000)});
    if (!health.ok || !(health.headers.get("content-type") || "").includes("application/json"))
      throw new Error(`Port ${port} is occupied by another service.`);
    const data = await health.json();
    if (data.service !== "open-stream-clipper-api") throw new Error("Unexpected service on " + origin);
    if (!data.engineCapabilities) console.warn("Python engine unavailable. Check its virtual environment and FFmpeg.");
    const page = await fetch(origin, {signal: AbortSignal.timeout(3000)});
    if (!page.ok || !(await page.text()).includes('id="root"')) throw new Error("Studio is unavailable on " + origin);
    return true;
  } catch (error) {
    if (!(await portAvailable())) {
      if (error.cause?.code === "ECONNREFUSED" || error.cause?.code === "ECONNRESET" || error.cause?.code === "ETIMEDOUT" || error.cause?.code === "UND_ERR_CONNECT_TIMEOUT") return false;
      throw error;
    }
    return false;
  }
}
async function launch() {
  if (!(await identify())) {
    const logDir = path.join(process.env.OSC_LOCAL_DIR || path.join(process.env.LOCALAPPDATA, "OpenStreamClipper"), "logs");
    mkdirSync(logDir, {recursive:true});
    const logPath = path.join(logDir, "startup.log");
    const log = createWriteStream(logPath, {flags:"a"});
    console.log("Startup log:", logPath);
    const server = spawn(process.execPath, ["apps/api/dist/server.js"], {
      cwd:root, env:{...process.env, OSC_API_HOST:"127.0.0.1", OSC_SERVE_STUDIO:"true"}, windowsHide:true,
    });
    server.stdout.pipe(log, {end:false});
    server.stderr.pipe(log, {end:false});
    let ready = false;
    try {
      for (let i = 0; i < 60 && !ready; i++) {
        if (server.exitCode !== null) throw new Error("API exited during startup. See " + logPath);
        await delay(250);
        ready = await identify();
      }
      if (!ready) throw new Error("API readiness timed out. See " + logPath);
    } catch (error) {
      server.kill();
      throw error;
    }
    server.once("exit", () => log.end());
  }
  console.log("Cliporyx ready at", origin);
  if (!process.argv.includes("--no-open")) spawn("explorer.exe", [origin], {windowsHide:true, stdio:"ignore"}).unref();
}
launch().catch(error => { console.error(error.message); process.exitCode = 1; });
