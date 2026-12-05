import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MAX_BODY = 80 * 1024 * 1024;
const MAX_ASSETS = 50 * 1024 * 1024;
const token = process.env.DOCX_CONVERTER_TOKEN;
if (!token || token.length < 32) {
  throw new Error("A converter token of at least 32 characters is required");
}
let busy = false;

/** Run a fixed converter command, never a shell or user-selected program. */
export function run(command, args, cwd, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      signal,
      detached: process.platform !== "win32",
      stdio: ["ignore", "ignore", "pipe"],
    });
    const stopGroup = () => {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    };
    signal.addEventListener("abort", stopGroup, { once: true });
    child.once("close", () => signal.removeEventListener("abort", stopGroup));
    let diagnostic = "";
    child.stderr.on("data", (chunk) => {
      if (diagnostic.length < 4096) {
        diagnostic += chunk.toString();
      }
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Converter ${command} exited ${code}`))
    );
  });
}

/** Reject paths, duplicate names and oversized data before writing assets. */
export function validatePayload(payload) {
  if (
    typeof payload.html !== "string" ||
    Buffer.byteLength(payload.html) > 5 * 1024 * 1024 ||
    !Array.isArray(payload.assets) ||
    !Array.isArray(payload.diagrams) ||
    payload.assets.length + payload.diagrams.length > 1000
  ) {
    throw new Error("Invalid payload");
  }
  const names = new Set();
  let bytes = 0;
  for (const item of [...payload.assets, ...payload.diagrams]) {
    if (
      typeof item.name !== "string" ||
      !/^(image-\d+\.(png|jpg|gif|webp|svg)|diagram-\d+\.png)$/.test(
        item.name
      ) ||
      names.has(item.name)
    ) {
      throw new Error("Invalid asset name");
    }
    names.add(item.name);
    if ("data" in item) {
      if (
        typeof item.data !== "string" ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(item.data)
      ) {
        throw new Error("Invalid base64 asset");
      }
      bytes += Buffer.byteLength(item.data, "base64");
      if (Buffer.byteLength(item.data, "base64") > 20 * 1024 * 1024) {
        throw new Error("Asset exceeds limit");
      }
    } else if (
      typeof item.source !== "string" ||
      Buffer.byteLength(item.source) > 1024 * 1024
    ) {
      throw new Error("Invalid diagram");
    }
    if (bytes > MAX_ASSETS) {
      throw new Error("Assets exceed limit");
    }
  }
}

/** Convert prepared local content without Outline credentials or network access. */
export async function convert(payload) {
  validatePayload(payload);
  const directory = await mkdtemp(path.join(tmpdir(), "outline-docx-"));
  const signal = AbortSignal.timeout(120000);
  try {
    await writeFile(path.join(directory, "source.html"), payload.html, {
      mode: 0o600,
    });
    for (const asset of payload.assets) {
      await writeFile(
        path.join(directory, asset.name),
        Buffer.from(asset.data, "base64"),
        { mode: 0o600 }
      );
    }
    for (const diagram of payload.diagrams) {
      await writeFile(path.join(directory, "diagram.mmd"), diagram.source, {
        mode: 0o600,
      });
      await run(
        "mmdc",
        [
          "-i",
          "diagram.mmd",
          "-o",
          diagram.name,
          "-p",
          "/app/puppeteer.json",
          "-c",
          "/app/mermaid.json",
          "-b",
          "white",
        ],
        directory,
        signal
      );
    }
    await run(
      "pandoc",
      [
        "source.html",
        "--from=html",
        "--to=docx",
        "--reference-doc=/app/reference.docx",
        "--resource-path=.",
        "--output=output.docx",
      ],
      directory,
      signal
    );
    await run("python3", ["/app/verify.py", "output.docx"], directory, signal);
    const output = await readFile(path.join(directory, "output.docx"));
    if (output.length > MAX_BODY) {
      throw new Error("Output exceeds limit");
    }
    return output;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Internal authenticated endpoint with one conversion in flight. */
export function createServer() {
  return http.createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.writeHead(200).end('{"status":"ok"}');
      return;
    }
    const supplied = Buffer.from(request.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${token}`);
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== "POST" || request.url !== "/convert") {
      response.writeHead(404).end();
      return;
    }
    if (busy) {
      response.writeHead(429, { "Retry-After": "5" }).end();
      return;
    }
    busy = true;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > MAX_BODY) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const output = await convert(
        JSON.parse(Buffer.concat(chunks).toString("utf8"))
      );
      response
        .writeHead(200, {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Length": output.length,
          "Cache-Control": "no-store",
        })
        .end(output);
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "conversion_failed",
          error: error instanceof Error ? error.message : "unknown",
        })
      );
      response.writeHead(422).end('{"error":"Word conversion failed"}');
    } finally {
      busy = false;
    }
  });
}

if (
  process.argv[1] === new URL(import.meta.url).pathname ||
  process.argv[1]?.endsWith("server.mjs")
) {
  createServer().listen(8090, "0.0.0.0");
}
