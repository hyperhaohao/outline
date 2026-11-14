import { Op } from "sequelize";
import type { NavigationNode } from "@shared/types";
import type {
  AuthorizedNavigationCollection,
  AuthorizedNavigationNode,
  AuthorizedNavigationResult,
} from "@shared/types/AuthorizedNavigation";
import {
  Collection,
  Document,
  Group,
  GroupMembership,
  GroupUser,
  type User,
  UserMembership,
} from "@server/models";
import { sortNavigationNodes } from "@shared/utils/collections";
import { can } from "@server/policies";

/**
 * 读取当前员工原生授权的部分集合导航；内部分享链接不参与候选计算。
 *
 * @param user 当前已认证用户。
 * @param collectionId 按需展开的集合ID，省略时仅返回分组及可读ID。
 * @returns 经过当前权限过滤的最小目录数据。
 */
export async function loadAuthorizedNavigation(
  user: User,
  collectionId?: string
): Promise<AuthorizedNavigationResult> {
  const enabled = process.env.RUIMA_AUTHORIZED_NAVIGATION !== "false";
  if (
    !enabled ||
    user.isGuest ||
    user.isSuspended ||
    user.deletedAt ||
    user.isInvited
  ) {
    return { enabled: enabled && !user.isGuest, collections: [] };
  }
  const [direct, grouped] = await Promise.all([
    UserMembership.findAll({
      attributes: ["documentId"],
      where: { userId: user.id, documentId: { [Op.ne]: null } },
    }),
    GroupMembership.findAll({
      attributes: ["documentId"],
      where: { documentId: { [Op.ne]: null } },
      include: [
        {
          model: Group,
          required: true,
          where: { teamId: user.teamId },
          include: [
            { model: GroupUser, required: true, where: { userId: user.id } },
          ],
        },
      ],
    }),
  ]);
  const ids = [
    ...new Set(
      [...direct, ...grouped].flatMap((m) =>
        m.documentId ? [m.documentId] : []
      )
    ),
  ];
  if (!ids.length) {
    return { enabled, collections: [] };
  }
  const documents = await Document.scope([
    "withoutContent",
    { method: ["withMembership", user.id] },
  ]).findAll({
    where: {
      id: ids,
      teamId: user.teamId,
      publishedAt: { [Op.ne]: null },
      archivedAt: null,
      deletedAt: null,
      ...(collectionId ? { collectionId } : {}),
    },
  });
  const groups = new Map<
    string,
    { collection: Collection; documents: Document[] }
  >();
  for (const document of documents) {
    const collection = document.collection;
    if (
      !collection ||
      collection.isPersonal ||
      !collection.isActive ||
      collection.teamId !== user.teamId ||
      document.template ||
      can(user, "readDocument", collection) ||
      !can(user, "read", document)
    ) {
      continue;
    }
    const group = groups.get(collection.id) ?? { collection, documents: [] };
    group.documents.push(document);
    groups.set(collection.id, group);
  }
  const result: AuthorizedNavigationCollection[] = [];
  for (const group of groups.values()) {
    const { collection } = group;
    let nodes: AuthorizedNavigationNode[] | undefined;
    if (collectionId) {
      const current = await Collection.findByPk(collection.id, {
        includeDocumentStructure: true,
      });
      if (!current?.isActive || current.isPersonal) {
        continue;
      }
      nodes = filterAuthorizedTree(
        sortNavigationNodes(
          current.documentStructure ?? [],
          current.sort,
          false
        ),
        group.documents
      );
    }
    result.push({
      id: collection.id,
      name: collection.name,
      navigationOnly: true,
      icon: collection.icon,
      color: collection.color,
      isPrivate: collection.permission === null,
      index: collection.index,
      documentIds: group.documents.map((doc) => doc.id),
      ...(nodes ? { documents: nodes } : {}),
    });
  }
  result.sort(
    (a, b) =>
      (a.index ?? "").localeCompare(b.index ?? "", "en") ||
      a.name.localeCompare(b.name)
  );
  return { enabled, collections: result };
}

/**
 * 保留原目录顺序，移除无权父节点并提升其可读后代；不复制原树标题。
 *
 * @param structure 原始集合结构，仅在服务端使用。
 * @param documents 经现行策略判定可读的文档。
 * @returns 不包含无权元信息的目录。
 */
export function filterAuthorizedTree(
  structure: NavigationNode[],
  documents: Document[]
): AuthorizedNavigationNode[] {
  const readable = new Map(documents.map((doc) => [doc.id, doc]));
  const seen = new Set<string>();
  const nodeFor = (
    doc: Document,
    children: AuthorizedNavigationNode[]
  ): AuthorizedNavigationNode => ({
    id: doc.id,
    title: doc.title,
    url: doc.path,
    icon: doc.icon,
    color: doc.color,
    children,
  });
  const visit = (nodes: NavigationNode[]): AuthorizedNavigationNode[] =>
    nodes.flatMap((node) => {
      if (seen.has(node.id)) {
        return [];
      }
      seen.add(node.id);
      const children = visit(node.children ?? []);
      const doc = readable.get(node.id);
      return doc ? [nodeFor(doc, children)] : children;
    });
  const result = visit(structure);
  for (const doc of documents) {
    if (!seen.has(doc.id)) {
      result.push(nodeFor(doc, []));
    }
  }
  return result;
}
