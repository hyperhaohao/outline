import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { ZipFile } from "yazl";
import {
  buildAttachmentPreview,
  selectPreviewEntry,
  validatePreviewPath,
} from "./attachmentPreviewFiles";

async function zip(entries: [string, Buffer][]) {
  const archive = new ZipFile();
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    archive.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on("error", reject);
  });
  for (const [name, content] of entries) {
    archive.addBuffer(content, name);
  }
  archive.end();
  return result;
}

describe("attachment website extraction", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "outline-preview-"));
  });
  afterEach(async () => {
    await fs.remove(root);
  });

  it("retains HTML scripts byte for byte without executing them", async () => {
    const html = Buffer.from(
      '<script>document.body.dataset.test="interactive"</script>'
    );
    const result = await buildAttachmentPreview(root, "report.html", html);
    expect(
      await fs.readFile(path.join(root, result.digest, "site/index.html"))
    ).toEqual(html);
    expect(result.entry).toBe("index.html");
  });

  it("preserves relative resources and strips one enclosing website folder", async () => {
    const image = Buffer.from([0, 128, 255, 1]);
    const bytes = await zip([
      ["网站/index.html", Buffer.from('<script src="assets/app.js"></script>')],
      ["网站/assets/app.js", Buffer.from("document.body.textContent='ok'")],
      ["网站/assets/图片.png", image],
      ["网站/pages/detail.html", Buffer.from("detail")],
    ]);
    const result = await buildAttachmentPreview(root, "website.zip", bytes);
    expect(result.entry).toBe("index.html");
    expect(result.entries).toEqual(["index.html", "pages/detail.html"]);
    expect(
      await fs.readFile(path.join(root, result.digest, "site/assets/图片.png"))
    ).toEqual(image);
    const repeated = await buildAttachmentPreview(root, "website.zip", bytes);
    expect(repeated.digest).toBe(result.digest);
  });

  it("asks for an entry when multiple HTML files lack an index", () => {
    expect(selectPreviewEntry(["a.html", "b.html"])).toBeUndefined();
    expect(selectPreviewEntry(["INDEX.HTM", "a.html"])).toBe("INDEX.HTM");
  });

  it.each([
    "../secret",
    "/absolute",
    "C:/secret",
    "a/../../secret",
    "a\\secret",
    "a/./b",
    "a//b",
    "a\0b",
  ])("rejects unsafe path %s", (value) => {
    expect(() => validatePreviewPath(value)).toThrow();
  });

  it("rejects an archive with case-colliding paths", async () => {
    const bytes = await zip([
      ["index.html", Buffer.from("one")],
      ["INDEX.HTML", Buffer.from("two")],
    ]);
    await expect(
      buildAttachmentPreview(root, "website.zip", bytes)
    ).rejects.toThrow("Duplicate");
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("rejects a normal non-website ZIP without publishing derived files", async () => {
    const bytes = await zip([["readme.txt", Buffer.from("notes")]]);
    await expect(
      buildAttachmentPreview(root, "files.zip", bytes)
    ).rejects.toThrow("no HTML");
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("rejects nested archives and oversized files", async () => {
    const nested = await zip([
      ["index.html", Buffer.from("ok")],
      ["inner.zip", Buffer.from("zip")],
    ]);
    await expect(
      buildAttachmentPreview(root, "site.zip", nested)
    ).rejects.toThrow("Nested");
    const oversized = await zip([
      ["index.html", Buffer.alloc(20 * 1024 * 1024 + 1)],
    ]);
    await expect(
      buildAttachmentPreview(root, "site.zip", oversized)
    ).rejects.toThrow();
  });
});
