import { createHash } from "node:crypto";
import { loadPublicShare } from "@server/commands/shareLoader";
import { AuthorizationError, NotFoundError } from "@server/errors";
import { Attachment, Document, type User } from "@server/models";
import { DocumentHelper } from "@server/models/helpers/DocumentHelper";
import { ProsemirrorHelper } from "@server/models/helpers/ProsemirrorHelper";
import { authorize } from "@server/policies";
import { AuthenticationType } from "@shared/types";
import { authorizePersonalAttachment } from "./personalAccess";

/** Resource identity is fixed in the session; caller supplied paths never choose a document. */
export interface PreviewResource {
  id: string;
  documentId?: string;
  shareId?: string;
}

/** Every preparation and resource read revalidates the current document policy. */
export async function authorizeAttachmentPreview(
  user: User,
  resource: PreviewResource
) {
  if (user.isSuspended || user.deletedAt || user.isGuest || user.isInvited) {
    throw AuthorizationError();
  }
  const attachment = await Attachment.findByPk(resource.id, {
    rejectOnEmpty: true,
  });
  if (attachment.teamId !== user.teamId) {
    throw NotFoundError();
  }
  const documentId = resource.documentId ?? attachment.documentId;
  if (!documentId) {
    throw NotFoundError();
  }
  let document: Document | null;
  if (resource.shareId) {
    const result = await loadPublicShare({
      id: resource.shareId,
      documentId,
      user,
      teamId: user.teamId,
      authenticationType: AuthenticationType.APP,
    });
    // Share loading validates access; policy checks also need this reader's memberships.
    document = result.document
      ? await Document.findByPk(result.document.id, { userId: user.id })
      : null;
  } else {
    document = await Document.findByPk(documentId, { userId: user.id });
    if (document) {
      authorize(user, "read", document);
    }
  }
  if (!document || !document.isActive || document.teamId !== user.teamId) {
    throw NotFoundError();
  }
  const ids = ProsemirrorHelper.parseAttachmentIds(
    DocumentHelper.toProsemirror(document)
  );
  if (!ids.includes(attachment.id)) {
    throw NotFoundError();
  }
  // A copied reference cannot grant access to another person's source attachment.
  // A valid share of the source document has already been checked above.
  if (attachment.documentId && attachment.documentId !== document.id) {
    await authorizePersonalAttachment(user, attachment);
  }
  return { attachment, document };
}

/** Immutable upload metadata binds jobs and sessions to the same attachment revision. */
export function attachmentPreviewVersion(attachment: Attachment): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        attachment.id,
        attachment.key,
        String(attachment.size),
        attachment.updatedAt,
      ])
    )
    .digest("hex");
}

/** Rotating a user's login secret also invalidates their outstanding preview sessions. */
export function previewIdentityVersion(user: User): string {
  return createHash("sha256").update(user.jwtSecret).digest("hex");
}
