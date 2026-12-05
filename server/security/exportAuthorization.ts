import type { ExportApproval } from "@server/models";
import {
  ApiKey,
  OAuthAuthentication,
  Collection,
  Document,
  Team,
  User,
  type FileOperation,
} from "@server/models";
import { Op } from "sequelize";
import { authorize } from "@server/policies";
import { isPersonalSupervisor } from "@server/policies/utils";
import { validateApprovedFileOperation } from "./exportApprovalAuthorization";
import { AuthorizationError } from "@server/errors";
import { FileOperationType, type NavigationNode } from "@shared/types";

/** 根据当前角色、工作区设置与资源权限统一判断导出能力。 */
export function authorizeExport(
  user: User,
  resource: Document | Collection | Team | null | undefined,
  phase: "create" | "download" = "create",
  approval?: ExportApproval
): asserts resource is Document | Collection | Team {
  if (!resource) {
    throw AuthorizationError();
  }
  if (process.env.RUIMA_SAFE_MODE === "true") {
    throw AuthorizationError("维护期间暂停导出");
  }
  if (!user.isAdmin) {
    if (
      !approval ||
      approval.userId !== user.id ||
      approval.teamId !== user.teamId ||
      !["approved", "consumed"].includes(approval.status) ||
      approval.action !== "export"
    ) {
      throw AuthorizationError("请先提交导出申请，等待知识库管理员审核");
    }
    if (
      resource instanceof Team ||
      (resource instanceof Document &&
        !approval.manifest.some((item) => item.id === resource.id))
    ) {
      throw AuthorizationError();
    }
    authorize(
      user,
      resource instanceof Document ? "read" : "readDocument",
      resource
    );
    const collection =
      resource instanceof Collection ? resource : resource.collection;
    if (isPersonalSupervisor(user, collection)) {
      throw AuthorizationError();
    }
    return;
  }
  const action =
    resource instanceof Document
      ? "download"
      : resource instanceof Collection
        ? phase === "download"
          ? "download"
          : "export"
        : "createExport";
  authorize(user, action, resource);
}

/** 历史任务和执行任务均重新加载授权数据，不能信任创建时的快照。 */
export async function authorizeExportOperation(
  userId: string,
  operation: FileOperation,
  checkOrigin = false
) {
  if (operation.type !== FileOperationType.Export) {
    return undefined;
  }
  const user = await User.findByPk(userId, {
    include: [{ model: Team, as: "team", required: true }],
    rejectOnEmpty: true,
  });
  if (user.isSuspended || user.teamId !== operation.teamId) {
    throw AuthorizationError();
  }
  // 个人导出的历史快照始终属于原所有者，文档移到公共集合后也不能扩大下载范围。
  if (
    operation.options?.personalOwnerId &&
    operation.options.personalOwnerId !== user.id
  ) {
    throw AuthorizationError();
  }
  // 旧归档没有实际文档清单，当前目录不能证明已移走的历史正文仍可访问。
  // 非管理员可重新导出当前授权内容；待执行任务会在生成文件前建立清单。
  if (
    !checkOrigin &&
    !user.isAdmin &&
    !Array.isArray(operation.options?.exportedDocumentIds)
  ) {
    throw AuthorizationError();
  }
  const origin = operation.options?.audit;
  if (checkOrigin && origin?.credentialId) {
    const credential =
      (await ApiKey.findByPk(origin.credentialId)) ??
      (await OAuthAuthentication.findByPk(origin.credentialId));
    const method = operation.documentId
      ? "documents.export"
      : operation.collectionId
        ? "collections.export"
        : "collections.export_all";
    if (
      !credential ||
      credential.userId !== user.id ||
      !credential.canAccess(`/api/${method}`) ||
      (credential instanceof ApiKey &&
        credential.expiresAt &&
        credential.expiresAt < new Date()) ||
      (credential instanceof OAuthAuthentication &&
        credential.accessTokenExpiresAt < new Date())
    ) {
      throw AuthorizationError();
    }
  }
  if (process.env.RUIMA_SAFE_MODE === "true") {
    throw AuthorizationError("维护期间暂停导出文件读取");
  }
  if (!user.isAdmin || operation.options?.approvalId) {
    await validateApprovedFileOperation(user, operation);
    return user;
  }
  let ids: string[] = [];
  if (operation.documentId) {
    const document = await Document.findByPk(operation.documentId, {
      userId,
      rejectOnEmpty: true,
    });
    authorizeExport(user, document);
    ids = await exportDocumentIds(document);
  } else if (operation.collectionId) {
    const collection = await Collection.findByPk(operation.collectionId, {
      userId,
      rejectOnEmpty: true,
    });
    // 创建和执行仍要求集合导出资格；历史下载沿用既有集合 download 权限。
    authorizeExport(user, collection, checkOrigin ? "create" : "download");
    ids = await exportDocumentIds(collection);
  } else {
    authorizeExport(user, user.team);
  }
  ids = [
    ...new Set([...(operation.options?.exportedDocumentIds ?? []), ...ids]),
  ];
  await authorizeExportDocuments(user, ids);
  if (checkOrigin && ids.length) {
    await operation.update(
      { options: { ...operation.options, exportedDocumentIds: ids } },
      { hooks: false }
    );
  }
  return user;
}

/** 创建、执行和下载共用当前正文清单，创建任务前也逐篇检查子文档。 */
export async function exportDocumentIds(resource: Document | Collection) {
  if (resource instanceof Document) {
    return [
      resource.id,
      ...(await resource.findAllChildDocumentIds({
        archivedAt: null,
        publishedAt: { [Op.ne]: null },
      })),
    ];
  }
  const documents = await Document.findAll({
    attributes: ["id"],
    where: {
      collectionId: resource.id,
      teamId: resource.teamId,
      archivedAt: null,
      publishedAt: { [Op.ne]: null },
    },
  });
  return documents.map((document) => document.id);
}

/** 保存实际传给导出器的树快照，文档随后移走也不能从授权清单消失。 */
export async function verifyExportTree(
  user: User,
  operation: FileOperation,
  nodes: NavigationNode[]
) {
  const approved =
    !user.isAdmin || operation.options?.approvalId
      ? await validateApprovedFileOperation(user, operation)
      : undefined;
  const ids = new Set(operation.options?.exportedDocumentIds ?? []);
  const visit = (tree: NavigationNode[]) =>
    tree.forEach((node) => {
      ids.add(node.id);
      visit(node.children ?? []);
    });
  visit(nodes);
  if (
    approved &&
    [...ids].some((id) => !approved.manifest.some((item) => item.id === id))
  ) {
    throw AuthorizationError("导出树超出已批准范围");
  }
  await authorizeExportDocuments(user, [...ids], approved);
  const versionRows = await Document.findAll({
    where: { id: [...ids], teamId: user.teamId },
    attributes: ["id", "revisionCount", "updatedAt"],
  });
  const documentVersions = versionRows.map((row) => ({
    id: row.id,
    revision: row.revisionCount,
    updatedAt: row.updatedAt.toISOString(),
  }));
  await operation.update(
    {
      options: {
        ...operation.options,
        exportedDocumentIds: [...ids],
        documentVersions,
      },
    },
    { hooks: false }
  );
}

/** 包含子文档或集合内容时逐篇校验，不能通过父文档绕过更严格的子文档权限。 */
export async function authorizeExportDocuments(
  user: User,
  ids: string[],
  approval?: ExportApproval
) {
  for (let offset = 0; offset < ids.length; offset += 20) {
    await Promise.all(
      ids.slice(offset, offset + 20).map(async (id) => {
        const document = await Document.findByPk(id, {
          userId: user.id,
          rejectOnEmpty: true,
        });
        authorizeExport(user, document, "create", approval);
      })
    );
  }
}
