import test from "node:test";
import assert from "node:assert/strict";
process.env.DOCX_CONVERTER_TOKEN = "synthetic-converter-test-token-0000000000";
const { validatePayload, createServer } = await import("./server.mjs");

test("valid local resources pass payload validation", () => {
  assert.doesNotThrow(() =>
    validatePayload({
      html: "<p>中文</p>",
      assets: [{ name: "image-0.png", data: "aGVsbG8=" }],
      diagrams: [{ name: "diagram-0.png", source: "graph TD; A-->B" }],
    })
  );
});
test("path traversal, duplicate names, malformed base64 and oversized diagrams fail", () => {
  for (const assets of [
    [{ name: "../secret.png", data: "YQ==" }],
    [
      { name: "image-0.png", data: "YQ==" },
      { name: "image-0.png", data: "Yg==" },
    ],
    [{ name: "image-0.png", data: "not-base64!" }],
  ]) {
    assert.throws(() =>
      validatePayload({ html: "<p>test</p>", assets, diagrams: [] })
    );
  }
  assert.throws(() =>
    validatePayload({
      html: "<p>test</p>",
      assets: [],
      diagrams: [
        { name: "diagram-0.png", source: "x".repeat(1024 * 1024 + 1) },
      ],
    })
  );
});
test("internal endpoint authenticates requests and rejects invalid payloads", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(origin + "/health")).status, 200);
    assert.equal(
      (await fetch(origin + "/convert", { method: "POST", body: "{}" })).status,
      401
    );
    const invalid = await fetch(origin + "/convert", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.DOCX_CONVERTER_TOKEN}` },
      body: "{}",
    });
    assert.equal(invalid.status, 422);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
