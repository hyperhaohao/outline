import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import ZipHelper from "./ZipHelper";

/** Limits apply to the bytes actually read, as well as ZIP metadata. */
export const previewLimits = {
  upload: 50 * 1024 * 1024,
  total: 200 * 1024 * 1024,
  file: 20 * 1024 * 1024,
  count: 2000,
};

/** Reject paths that could escape an immutable website root. */
export function validatePreviewPath(value: string): string {
  if (
    !value ||
    value.length > 1024 ||
    Array.from(value).some(
      (character) =>
        character === "\\" ||
        character.charCodeAt(0) < 32 ||
        character.charCodeAt(0) === 127
    ) ||
    value.startsWith("/") ||
    /^[a-z]:/i.test(value) ||
    value.split("/").some((part) => part === ".." || part === "." || !part)
  ) {
    throw new Error("Invalid website resource path");
  }
  return value;
}

/** Choose a conventional homepage without hiding other HTML entry points. */
export function selectPreviewEntry(entries: string[]): string | undefined {
  for (const name of ["index.html", "index.htm"]) {
    const match = entries.find((entry) => entry.toLowerCase() === name);
    if (match) {
      return match;
    }
  }
  return entries.length === 1 ? entries[0] : undefined;
}

/** Extract a website with the existing ZIP reader; never rewrite its sources. */
export async function buildAttachmentPreview(
  root: string,
  name: string,
  bytes: Buffer
): Promise<{ digest: string; entries: string[]; entry?: string }> {
  if (bytes.length > previewLimits.upload) {
    throw new Error("Website attachment exceeds 50 MiB");
  }
  const digest = createHash("sha256")
    .update("website-v1\0" + name + "\0")
    .update(bytes)
    .digest("hex");
  const destination = path.join(root, digest);
  const temporary = path.join(root, ".building-" + randomUUID());
  await fs.ensureDir(root, { mode: 0o755 });
  await fs.ensureDir(temporary, { mode: 0o700 });
  try {
    const files = new Map<string, Buffer>();
    const seen = new Set<string>();
    let total = 0;
    const addFile = (fileName: string, content: Buffer) => {
      validatePreviewPath(fileName);
      const collisionKey = fileName.normalize("NFC").toLowerCase();
      if (seen.has(collisionKey)) {
        throw new Error("Duplicate website path");
      }
      seen.add(collisionKey);
      total += content.length;
      if (
        seen.size > previewLimits.count ||
        content.length > previewLimits.file ||
        total > previewLimits.total
      ) {
        throw new Error("Website resource limit exceeded");
      }
      files.set(fileName, content);
    };
    if (/\.html?$/i.test(name)) {
      addFile("index.html", bytes);
    } else if (/\.zip$/i.test(name)) {
      let entryCount = 0;
      await ZipHelper.walk(
        bytes,
        async (entry) => {
          entryCount++;
          if (entryCount > previewLimits.count || entry.isSymbolicLink) {
            throw new Error("Unsafe ZIP entry or too many files");
          }
          const fileName = entry.fileName.replace(/\/$/, "");
          validatePreviewPath(fileName);
          if (entry.isDirectory) {
            return;
          }
          if (/\.(zip|rar|7z|tar|gz)$/i.test(fileName)) {
            throw new Error("Nested archives are not supported");
          }
          addFile(fileName, await entry.readBuffer(previewLimits.file));
        },
        {
          rejectInvalidNames: true,
          maxEntries: previewLimits.count,
          maxTotalSize: previewLimits.total,
        }
      );
    } else {
      throw new Error(
        "Only HTML, HTM and website ZIP attachments can be previewed"
      );
    }
    const fileNames = [...files.keys()];
    const top = new Set(fileNames.map((file) => file.split("/")[0]));
    const prefix =
      top.size === 1 && fileNames.every((file) => file.includes("/"))
        ? [...top][0] + "/"
        : "";
    const entries = fileNames
      .filter((file) => /\.html?$/i.test(file))
      .map((file) => file.slice(prefix.length))
      .sort();
    if (!entries.length) {
      throw new Error("This ZIP contains no HTML website");
    }
    for (const [file, content] of files) {
      const target = path.join(temporary, "site", file.slice(prefix.length));
      await fs.ensureDir(path.dirname(target), { mode: 0o755 });
      await fs.writeFile(target, content, { mode: 0o644, flag: "wx" });
    }
    const manifest = { digest, entries, entry: selectPreviewEntry(entries) };
    await fs.writeJson(path.join(temporary, "manifest.json"), manifest);
    await fs.chmod(temporary, 0o755);
    try {
      await fs.rename(temporary, destination);
    } catch (error) {
      if (!(await fs.pathExists(path.join(destination, "manifest.json")))) {
        throw error;
      }
    }
    return manifest;
  } finally {
    await fs.remove(temporary);
  }
}
