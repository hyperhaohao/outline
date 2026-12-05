import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import fs from "fs-extra";
import { JSDOM } from "jsdom";
import type { NavigationNode } from "@shared/types";
import {
  Document,
  type FileOperation,
  type Collection,
  type User,
} from "@server/models";
import { DocumentHelper } from "@server/models/helpers/DocumentHelper";
import { authorizeAttachmentPreview } from "@server/security/attachmentPreviews";
import { authorizeExportOperation } from "@server/security/exportAuthorization";
import { InvalidRequestError, AuthorizationError } from "@server/errors";
import ExportTask from "./ExportTask";

/** Convert one authorized document using a credential-free internal service. */
export default class ExportDOCXTask extends ExportTask {
  public async loadDataAndExport(
    operation: FileOperation,
    user: User
  ): Promise<string> {
    if (!operation.documentId || operation.options?.includeChildDocuments) {
      throw InvalidRequestError("Word export supports a single document only.");
    }
    const endpoint = process.env.DOCX_CONVERTER_URL;
    const token = process.env.DOCX_CONVERTER_TOKEN;
    if (!endpoint || !token) {
      throw new Error("Word converter is not configured");
    }
    await authorizeExportOperation(user.id, operation, true);
    const document = await Document.findByPk(operation.documentId, {
      userId: user.id,
      rejectOnEmpty: true,
    });
    await operation.update({
      options: {
        ...operation.options,
        exportedDocumentIds: [document.id],
        documentVersions: [
          {
            id: document.id,
            revision: document.revisionCount,
            updatedAt: document.updatedAt.toISOString(),
          },
        ],
      },
    });
    const dom = new JSDOM(await DocumentHelper.toStaticHTML(document));
    const body = dom.window.document;
    body
      .querySelectorAll("script,style,iframe,video,audio,object,embed")
      .forEach((element) => {
        const link = body.createElement("p");
        const href =
          element.getAttribute("src") ?? element.getAttribute("data");
        if (href) {
          const anchor = body.createElement("a");
          anchor.href = href;
          anchor.textContent = "嵌入内容（打开原链接）";
          link.append(anchor);
        }
        element.replaceWith(link);
      });
    const assets: { name: string; data: string }[] = [];
    const diagrams: { name: string; source: string }[] = [];
    let total = 0;
    for (const image of body.querySelectorAll("img")) {
      const src = image.getAttribute("src") ?? "";
      const url = new URL(src, "http://outline.invalid");
      const id =
        url.pathname === "/api/attachments.redirect"
          ? url.searchParams.get("id")
          : null;
      if (id) {
        const { attachment } = await authorizeAttachmentPreview(user, {
          id,
          documentId: document.id,
        });
        if (attachment.documentId && attachment.documentId !== document.id) {
          const source = await Document.findByPk(attachment.documentId, {
            userId: user.id,
            includeContent: false,
            rejectOnEmpty: true,
          });
          if (
            source.collection?.isPersonal &&
            source.collection.ownerId !== user.id
          ) {
            throw AuthorizationError("监管查阅不能用于导出他人的个人附件");
          }
        }
        if (
          !attachment.contentType?.startsWith("image/") ||
          attachment.size > 20 * 1024 * 1024
        ) {
          throw new Error("Unsupported or oversized internal image");
        }
        const buffer = await attachment.buffer;
        if (!buffer?.length) {
          throw new Error("Internal image is missing");
        }
        total += buffer.length;
        if (total > 50 * 1024 * 1024) {
          throw new Error("Word export assets exceed 50 MiB");
        }
        const extensions: Record<string, string> = {
          "image/png": ".png",
          "image/jpeg": ".jpg",
          "image/gif": ".gif",
          "image/webp": ".webp",
          "image/svg+xml": ".svg",
        };
        const extension = extensions[attachment.contentType];
        if (!extension) {
          throw new Error("Unsupported internal image type");
        }
        const name = `image-${assets.length}${extension}`;
        assets.push({ name, data: buffer.toString("base64") });
        image.setAttribute("src", name);
      } else {
        const link = body.createElement("a");
        link.href = src;
        link.textContent = `[外部图片未嵌入] ${image.getAttribute("alt") ?? src}`;
        image.replaceWith(link);
      }
    }
    for (const code of body.querySelectorAll("pre")) {
      if (
        code.matches('[data-language="mermaid"],.mermaid') ||
        code.parentElement?.matches(
          '[data-language="mermaid"],[data-language="mermaidjs"]'
        ) ||
        code.querySelector('code.language-mermaid,[data-language="mermaid"]')
      ) {
        const name = `diagram-${diagrams.length}.png`;
        diagrams.push({ name, source: code.textContent ?? "" });
        const image = body.createElement("img");
        image.src = name;
        image.alt = "Mermaid图表";
        code.replaceWith(image);
      }
    }
    body
      .querySelectorAll("a[href^='/']")
      .forEach((anchor) =>
        anchor.setAttribute(
          "href",
          new URL(anchor.getAttribute("href") ?? "/", user.team.url).href
        )
      );
    const response = await fetch(new URL("/convert", endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        html: body.documentElement.outerHTML,
        assets,
        diagrams,
      }),
      signal: AbortSignal.timeout(125000),
    });
    if (!response.ok) {
      throw new Error(`Word conversion failed (${response.status})`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (
      !buffer.length ||
      buffer.length > 80 * 1024 * 1024 ||
      buffer.readUInt32LE(0) !== 0x04034b50
    ) {
      throw new Error("Invalid Word output");
    }
    await authorizeExportOperation(user.id, operation, true);
    const file = path.join(os.tmpdir(), `outline-${randomUUID()}.docx`);
    await fs.writeFile(file, buffer, { mode: 0o600 });
    return file;
  }

  protected exportCollections(
    _collections: Collection[],
    _operation: FileOperation
  ): Promise<string> {
    return Promise.reject(new Error("Word collections are unsupported"));
  }
  protected exportDocument(
    _document: Document,
    _structure: NavigationNode[],
    _attachments: boolean
  ): Promise<string> {
    return Promise.reject(
      new Error("Use the authorized Word task entry point")
    );
  }
}
