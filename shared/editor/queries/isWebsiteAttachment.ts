import type { Node } from "prosemirror-model";

/** Recognize website candidates without changing the original attachment URL. */
export function isWebsiteAttachment(node: Node): boolean {
  return /\.(html?|zip)$/i.test(node.attrs.title ?? "");
}

/** Carry only stable attachment and document identifiers into the authenticated viewer. */
export function websiteAttachmentPreviewUrl(
  node: Node,
  documentId?: string
): string | undefined {
  try {
    const url = new URL(node.attrs.href, "https://outline.invalid");
    const id = url.searchParams.get("id") ?? node.attrs.id;
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) {
      return;
    }
    const params = new URLSearchParams({ id });
    const document = url.searchParams.get("documentId") ?? documentId;
    if (document && /^[a-f0-9-]{36}$/i.test(document)) {
      params.set("documentId", document);
    }
    const share = url.searchParams.get("shareId");
    if (share) {
      params.set("shareId", share);
    }
    return `/attachment-preview?${params.toString()}`;
  } catch {
    return;
  }
}
