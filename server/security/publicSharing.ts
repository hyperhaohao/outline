import { Collection, Document, User, type Share } from "@server/models";
import { NotFoundError } from "@server/errors";
import { canManageInternalShare } from "./internalSharing";
import { Op } from "sequelize";
import { can } from "@server/policies";

/** Only workspace administrators may publish resources they can actually manage. */
export function canManagePublicShare(
  user: User,
  resource: Document | Collection | null | undefined
): boolean {
  return (
    user.isAdmin &&
    process.env.RUIMA_SAFE_MODE !== "true" &&
    !(resource instanceof Collection && resource.isPersonal) &&
    canManageInternalShare(user, resource)
  );
}

/** Recheck explicit publication and the current publisher, without requiring a reader account. */
export async function authorizePublicShare(share: Share): Promise<void> {
  if (
    share.audience !== "public" ||
    !share.published ||
    share.publicAccessVersion !== 1 ||
    share.revokedAt ||
    share.isExpired
  ) {
    throw NotFoundError();
  }
  const publisher = await User.scope("withTeam").findByPk(share.userId);
  const resource =
    publisher && share.documentId
      ? await Document.findByPk(share.documentId, { userId: publisher.id })
      : publisher && share.collectionId
        ? await Collection.findByPk(share.collectionId, {
            userId: publisher.id,
          })
        : null;
  if (!publisher || !canManagePublicShare(publisher, resource)) {
    throw NotFoundError();
  }
}

/** Preview current published scope in batches without returning document bodies. */
export async function publicShareManifest(
  user: User,
  resource: Document | Collection,
  includeChildren: boolean
) {
  if (!canManagePublicShare(user, resource)) {
    throw NotFoundError();
  }
  const ids =
    resource instanceof Document
      ? [
          resource.id,
          ...(includeChildren
            ? await resource.findAllChildDocumentIds({ archivedAt: null })
            : []),
        ]
      : undefined;
  const rows = await Document.withMembershipScope(user.id).findAll({
    where: {
      teamId: user.teamId,
      collectionId:
        resource instanceof Collection ? resource.id : resource.collectionId,
      ...(ids ? { id: ids } : {}),
      archivedAt: null,
      publishedAt: { [Op.ne]: null },
    },
    attributes: { exclude: ["text", "content", "state"] },
    order: [
      ["createdAt", "ASC"],
      ["id", "ASC"],
    ],
    limit: 10001,
  });
  const readable = rows.filter((row) => can(user, "read", row));
  const byId = new Map(readable.map((row) => [row.id, row]));
  return readable.filter((row) => {
    const seen = new Set<string>();
    let current: Document | undefined = row;
    while (current && !seen.has(current.id)) {
      if (resource instanceof Document && current.id === resource.id) { return true; }
      if (resource instanceof Collection && !current.parentDocumentId) { return true; }
      seen.add(current.id);
      current = current.parentDocumentId ? byId.get(current.parentDocumentId) : undefined;
    }
    return false;
  }).map((row) => ({ id: row.id, title: row.title, url: row.path }));
}
