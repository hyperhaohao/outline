import type { WhereOptions } from "sequelize";
import { Op } from "sequelize";
import isUUID from "validator/lib/isUUID";
import { AuthenticationType } from "@shared/types";
import { AuthenticationError } from "@server/errors";
import type { NavigationNode } from "@shared/types";
import { UrlHelper } from "@shared/utils/UrlHelper";
import {
  AuthorizationError,
  InvalidRequestError,
  NotFoundError,
  PaymentRequiredError,
} from "@server/errors";
import { Collection, Document, Share, User } from "@server/models";
import { authorize, can } from "@server/policies";
import { authorizeInternalShareReader } from "@server/security/internalSharing";
import { authorizePublicShare } from "@server/security/publicSharing";

type LoadPublicShareProps = {
  id: string;
  collectionId?: string;
  documentId?: string;
  teamId?: string;
  user?: User;
  authenticationType?: AuthenticationType;
};

export async function loadPublicShare({
  id,
  collectionId,
  documentId,
  teamId,
  user,
  authenticationType,
}: LoadPublicShareProps) {
  const urlId =
    !isUUID(id) && UrlHelper.SHARE_URL_SLUG_REGEX.test(id) ? id : undefined;

  if (urlId && !teamId) {
    throw InvalidRequestError("teamId required for fetching share using urlId");
  }

  const where: WhereOptions<Share> = {
    revokedAt: {
      [Op.is]: null,
    },
  };

  if (urlId) {
    where.urlId = id;
    where.teamId = teamId;
  } else {
    where.id = id;
  }

  const share = await Share.findOne({
    where,
    include: [
      {
        model: Document.scope("withDrafts"),
        as: "document",
        include: [
          {
            model: Collection.scope("withDocumentStructure"),
            as: "collection",
            required: false,
          },
        ],
      },
      {
        model: Collection.scope("withDocumentStructure"),
        as: "collection",
      },
    ],
  });

  if (
    !share ||
    share.isExpired ||
    (teamId && share.teamId !== teamId) ||
    !!share.team.suspendedAt ||
    !!share.collection?.archivedAt ||
    !!share.document?.archivedAt
  ) {
    throw NotFoundError();
  }

  if (share.audience === "public") {
    await authorizePublicShare(share);
  } else {
    if (!user || authenticationType !== AuthenticationType.APP) {
      throw AuthenticationError("请先登录瑞玛知识库");
    }
    await authorizeInternalShareReader(user, share);
    const resource = share.documentId
      ? await Document.findByPk(share.documentId, { userId: user.id })
      : share.collectionId
        ? await Collection.findByPk(share.collectionId, { userId: user.id })
        : null;
    authorize(user, "read", resource);
  }

  const isDraftWithoutCollection =
    !!share.document?.isDraft && !share.document.collectionId;
  const associatedCollection = share.collection ?? share.document?.collection;

  if (
    !share.team.sharing ||
    (!isDraftWithoutCollection && !associatedCollection?.sharing)
  ) {
    throw AuthorizationError();
  }

  let sharedTree: NavigationNode | null = null;
  let document: Document | null = null;

  if (share.collection) {
    sharedTree = associatedCollection?.toNavigationNode() ?? null;
  } else if (share.document && share.includeChildDocuments) {
    sharedTree =
      associatedCollection?.getDocumentTree(share.document.id) ?? null;
  }

  if (sharedTree && share.domain) {
    sharedTree.url = "";
  }

  if (sharedTree) {
    sharedTree = await filterSharedTree(sharedTree, share, user);
  }

  if (collectionId && collectionId !== share.collectionId) {
    throw AuthorizationError();
  }

  if (documentId && documentId !== share.documentId) {
    document = await Document.findByPk(documentId, {
      rejectOnEmpty: true,
    });

    let isDocumentAccessible = share.documentId === document.id;

    if (share.includeChildDocuments) {
      const allIdsInSharedTree = getAllIdsInSharedTree(sharedTree);
      isDocumentAccessible = allIdsInSharedTree.includes(document.id);
    }

    if (!isDocumentAccessible) {
      throw AuthorizationError();
    }
  } else {
    document = share.document;
  }

  if (document && (!document.isActive || !document.publishedAt)) {
    throw NotFoundError();
  }
  if (document?.isTrialImport) {
    throw PaymentRequiredError();
  }
  if (document && share.audience === "workspace" && user) {
    const readable = await Document.findByPk(document.id, { userId: user.id });
    authorize(user, "read", readable);
  }

  return {
    share,
    sharedTree,
    collection: share.collection,
    document,
  };
}

/** Remove stale, moved, unpublished and unreadable nodes from a shared navigation tree. */
async function filterSharedTree(
  tree: NavigationNode,
  share: Share,
  user?: User
): Promise<NavigationNode | null> {
  const ids = getAllIdsInSharedTree(tree);
  const query = {
    where: {
      id: ids,
      teamId: share.teamId,
      archivedAt: null,
      publishedAt: { [Op.ne]: null },
    },
    attributes: { exclude: ["text", "content", "state"] },
  };
  const rows =
    share.audience === "workspace" && user
      ? await Document.withMembershipScope(user.id).findAll(query)
      : await Document.findAll(query);
  const allowed = new Map(
    rows
      .filter(
        (row) =>
          share.audience !== "workspace" || (user && can(user, "read", row))
      )
      .map((row) => [row.id, row])
  );
  const collectionId = share.collectionId ?? share.document?.collectionId;
  const visit = (
    node: NavigationNode,
    parentId: string | null,
    root = false
  ): NavigationNode | null => {
    const row = allowed.get(node.id);
    const collectionRoot = root && !!share.collectionId;
    if (
      !collectionRoot &&
      (!row ||
        row.collectionId !== collectionId ||
        (!root && row.parentDocumentId !== parentId))
    ) {
      return null;
    }
    return {
      ...node,
      children: node.children
        .map((child) => visit(child, collectionRoot ? null : node.id))
        .filter((child): child is NavigationNode => !!child),
    };
  };
  return visit(tree, null, true);
}

type LoadShareWithParentProps = {
  collectionId?: string;
  documentId?: string;
  user: User;
};

export async function loadShareWithParent({
  collectionId,
  documentId,
  user,
}: LoadShareWithParentProps) {
  const where: WhereOptions<Share> = {
    revokedAt: {
      [Op.is]: null,
    },
    teamId: user.teamId,
    audience: "public",
    publicAccessVersion: 1,
  };

  if (collectionId) {
    where.collectionId = collectionId;
  } else if (documentId) {
    where.documentId = documentId;
  }

  const share = await Share.scope({
    method: ["withCollectionPermissions", user.id],
  }).findOne({ where });

  if (collectionId || !documentId) {
    if (!share) {
      throw NotFoundError();
    }

    authorize(user, "read", share);

    if (collectionId) {
      authorize(user, "read", share.collection);
    }

    return { share, parentShare: null };
  }

  if (share) {
    authorize(user, "read", share);
    authorize(user, "read", share.document);
  }

  // A document without its own share can still inherit one from a parent.
  const document =
    share?.document ??
    (await Document.findByPk(documentId, { userId: user.id }));

  if (!document || !can(user, "read", document)) {
    throw NotFoundError();
  }

  const docCollectionId = document.collectionId;
  let parentShare: Share | null = null;

  // Load the parent shares and return one (needed for share toggle in UI).
  if (docCollectionId) {
    const [docCollection, collectionShare] = await Promise.all([
      Collection.findByPk(docCollectionId, {
        userId: user.id,
        includeDocumentStructure: true,
        rejectOnEmpty: true,
      }),
      Share.scope([
        { method: ["withCollectionPermissions", user.id] },
        "notExpired",
      ]).findOne({
        where: {
          revokedAt: {
            [Op.is]: null,
          },
          published: true,
          audience: "public",
          publicAccessVersion: 1,
          teamId: user.teamId,
          collectionId: docCollectionId,
        },
      }),
    ]);

    // prefer collection share if it exists and user has read access.
    if (
      collectionShare &&
      can(user, "read", collectionShare) &&
      can(user, "read", collectionShare.collection)
    ) {
      parentShare = collectionShare;
    } else {
      const parentDocIds = docCollection.getDocumentParents(documentId);

      const allParentShares = parentDocIds
        ? await Share.scope([
            { method: ["withCollectionPermissions", user.id] },
            "notExpired",
          ]).findAll({
            where: {
              revokedAt: {
                [Op.is]: null,
              },
              published: true,
              audience: "public",
              publicAccessVersion: 1,
              teamId: user.teamId,
              includeChildDocuments: true,
              documentId: parentDocIds,
            },
          })
        : null;

      parentShare =
        allParentShares?.find(
          (s) => can(user, "read", s) && can(user, "read", s.document)
        ) ?? null;
    }
  }

  return { share, parentShare };
}

/**
 * Recursively extracts all document IDs from a shared tree navigation node.
 *
 * @param sharedTree The navigation node representing the shared tree.
 * @returns Array of all document IDs in the tree.
 */
export function getAllIdsInSharedTree(
  sharedTree: NavigationNode | null
): string[] {
  if (!sharedTree) {
    return [];
  }

  const ids = [sharedTree.id];
  for (const child of sharedTree.children) {
    ids.push(...getAllIdsInSharedTree(child));
  }
  return ids;
}

/**
 * 返回有效内部分享的预览名称；不向匿名调用者返回模型、正文或附件。
 * 使用创建者检查链接当前有效性，实际阅读仍由原加载器校验登录员工。
 *
 * @param props 当前分享及工作区定位信息。
 * @returns 分享文章或集合的名称。
 */
export async function loadSharePreviewTitle(
  props: Pick<
    LoadPublicShareProps,
    "id" | "collectionId" | "documentId" | "teamId"
  >
): Promise<string | undefined> {
  if (!props.teamId || !props.id || process.env.RUIMA_SAFE_MODE === "true") {
    return undefined;
  }
  const share = await Share.unscoped().findOne({
    attributes: ["userId"],
    where: {
      ...(isUUID(props.id) ? { id: props.id } : { urlId: props.id }),
      teamId: props.teamId,
      revokedAt: null,
      published: false,
      audience: "workspace",
      internalEnabled: true,
    },
  });
  if (!share) {
    return undefined;
  }
  const creator = await User.scope("withTeam").findByPk(share.userId);
  if (!creator) {
    return undefined;
  }
  const result = await loadPublicShare({
    ...props,
    user: creator,
    authenticationType: AuthenticationType.APP,
  });
  if (
    result.document?.deletedAt ||
    result.collection?.deletedAt ||
    result.document?.collection?.deletedAt
  ) {
    return undefined;
  }
  return result.document?.title || result.collection?.name || undefined;
}
