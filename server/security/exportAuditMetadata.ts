import type { FileOperation } from "@server/models";
import type { AuditOperation } from "./audit";

/** Whitelisted metadata shared by export creation, workers and downloads. */
export function exportAuditMetadata(
  operation: FileOperation
): Partial<AuditOperation> {
  return {
    fileOperationId: operation.id,
    approvalId: operation.options?.approvalId,
    format: operation.format,
    resourceId:
      operation.documentId ?? operation.collectionId ?? operation.teamId,
    resourceType: operation.documentId
      ? "document"
      : operation.collectionId
        ? "collection"
        : "workspace",
    authorizationMode: operation.options?.approvalId
      ? "approval"
      : "admin_direct",
    documentVersions: operation.options?.documentVersions,
    documentCount: operation.options?.exportedDocumentIds?.length ?? 0,
  };
}
