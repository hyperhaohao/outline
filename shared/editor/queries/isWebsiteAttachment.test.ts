import { Schema } from "prosemirror-model";

const schema = new Schema({
  nodes: {
    doc: { content: "block*" },
    text: { group: "inline" },
    attachment: {
      group: "block",
      attrs: { title: {}, href: {}, id: { default: null } },
    },
  },
});
import {
  isWebsiteAttachment,
  websiteAttachmentPreviewUrl,
} from "./isWebsiteAttachment";

describe("website attachment navigation", () => {
  const id = "a1234567-1234-4234-8234-123456789012";
  it("preserves stable sharing context without embedding credentials", () => {
    const node = schema.nodes.attachment.create({
      title: "website.zip",
      href: `/api/shares.attachment?id=${id}&shareId=example&documentId=${id}`,
    });
    expect(isWebsiteAttachment(node)).toBe(true);
    const url = new URL(
      websiteAttachmentPreviewUrl(node) ?? "",
      "https://example.test"
    );
    expect(url.pathname).toBe("/attachment-preview");
    expect(url.searchParams.get("shareId")).toBe("example");
    expect(url.searchParams.get("documentId")).toBe(id);
  });
  it("ignores unrelated files and invalid identifiers", () => {
    const node = schema.nodes.attachment.create({
      title: "report.pdf",
      href: "/api/attachments.redirect?id=invalid",
    });
    expect(isWebsiteAttachment(node)).toBe(false);
    expect(websiteAttachmentPreviewUrl(node)).toBeUndefined();
  });
});
