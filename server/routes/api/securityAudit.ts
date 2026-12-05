import { InvalidRequestError } from "@server/errors";
import { auditRows } from "@server/security/auditQuery";
import Router from "@koa/router";
import { Op, type WhereOptions, type WhereAttributeHashValue } from "sequelize";
import { z } from "zod";
import { AuthenticationType, UserRole } from "@shared/types";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import { Document, Event, FileOperation, User } from "@server/models";
import { authorize, can } from "@server/policies";
import { presentPolicies } from "@server/presenters";
import { identityFromContext, recordAudit } from "@server/security/audit";
import type { APIContext } from "@server/types";
import { loadPublicShare } from "@server/commands/shareLoader";
import { validatePrintSession } from "@server/security/exportApprovalAuthorization";
import { BaseSchema } from "./schema";
import {
  getDingTalkIdentity,
  dingTalkIdentitySchema,
} from "@server/security/dingTalkIdentity";

const router = new Router();
const contextSchema = BaseSchema.extend({
  body: z.object({
    documentId: z.string().uuid(),
    accessTrace: z.string().uuid().optional(),
    shareId: z.string().optional(),
    approvalId: z.uuid().optional(),
    printSession: z.string().min(32).max(100).optional(),
  }),
});
const printSchema = BaseSchema.extend({
  body: z.object({
    documentId: z.string().uuid(),
    result: z.enum(["allowed", "denied"]),
    approvalId: z.uuid().optional(),
    printSession: z.string().min(32).max(100).optional(),
  }),
});
const listSchema = BaseSchema.extend({
  body: z.object({
    id: z.uuid().optional(),
    category: z.enum(["all", "export", "approval", "exceptions"]).optional(),
    query: z.string().max(200).optional(),
    format: z.string().max(100).optional(),
    fileOperationId: z.uuid().optional(),
    approvalId: z.uuid().optional(),
    traceId: z.uuid().optional(),
    authorizationMode: z.enum(["admin_direct", "approval"]).optional(),
    resourceId: z.uuid().optional(),
    manifestOffset: z.number().int().min(0).default(0),
    after: z.string().datetime().optional(),
    before: z.string().datetime().optional(),
    userId: z.string().uuid().optional(),
    channel: z.enum(["web", "api", "mcp", "worker"]).optional(),
    operation: z.string().max(100).optional(),
    result: z
      .enum(["attempt", "allowed", "denied", "complete", "queued", "failed"])
      .optional(),
    riskType: z
      .enum([
        "bulk_read",
        "permission_denied",
        "unknown_tool",
        "credential_scope",
      ])
      .optional(),
    offset: z.number().int().min(0).max(100000).default(0),
    limit: z.number().int().min(1).max(100).default(50),
  }),
});

router.post(
  "securityAudit.context",
  auth({ type: AuthenticationType.APP }),
  validate(contextSchema),
  async (ctx: APIContext<z.infer<typeof contextSchema>>) => {
    const { user } = ctx.state.auth;
    const document = await Document.findByPk(ctx.input.body.documentId, {
      userId: user.id,
      rejectOnEmpty: true,
    });
    const originalRead = !!can(user, "read", document);
    if (!originalRead && ctx.input.body.shareId) {
      await loadPublicShare({
        id: ctx.input.body.shareId,
        documentId: document.id,
        user,
        authenticationType: ctx.state.auth.type,
        teamId: user.teamId,
      });
    } else {
      authorize(user, "read", document);
    }
    const approvedPrintSession =
      originalRead &&
      process.env.RUIMA_SAFE_MODE !== "true" &&
      (await validatePrintSession(
        user,
        document.id,
        ctx.input.body.approvalId,
        ctx.input.body.printSession
      ));
    const identity = identityFromContext(ctx)!;
    const dingTalkIdentity = await getDingTalkIdentity(user);
    identity.dingTalkIdentity = dingTalkIdentity;
    let existing =
      ctx.input.body.accessTrace &&
      (await Event.findOne({
        where: {
          name: "security.audit",
          actorId: user.id,
          teamId: user.teamId,
          data: {
            [Op.contains]: {
              traceId: ctx.input.body.accessTrace,
              operation: "document.view",
              targetIds: [document.id],
            },
          } as unknown as WhereAttributeHashValue<Event["data"]>,
        },
      }));
    if (existing) {
      const previous = dingTalkIdentitySchema.safeParse(
        existing.data?.dingTalkIdentity
      );
      if (
        previous.success !== !!dingTalkIdentity ||
        (previous.success &&
          dingTalkIdentity &&
          (previous.data.unionId !== dingTalkIdentity.unionId ||
            previous.data.subject !== dingTalkIdentity.subject ||
            previous.data.issuer !== dingTalkIdentity.issuer))
      ) {
        existing = undefined;
      }
    }
    const recorded =
      !!existing ||
      (await recordAudit(identity, {
        operation: "document.view",
        result: "complete",
        targetIds: [document.id],
        documentCount: 1,
      }));
    ctx.body = {
      policies: presentPolicies(user, [document]),
      data: {
        traceId: existing
          ? ctx.input.body.accessTrace
          : recorded
            ? identity.traceId
            : undefined,
        name: user.name,
        userId: user.id,
        documentId: document.id,
        account: user.email ?? user.id,
        ...(dingTalkIdentity
          ? { dingTalkUnionId: dingTalkIdentity.unionId }
          : {}),
        approvedPrintSession,
        canPrint:
          originalRead &&
          (!!can(user, "download", document) || approvedPrintSession),
      },
    };
  }
);

router.post(
  "securityAudit.print",
  auth({ type: AuthenticationType.APP }),
  validate(printSchema),
  async (ctx: APIContext<z.infer<typeof printSchema>>) => {
    const { documentId, result } = ctx.input.body;
    const document = await Document.findByPk(documentId, {
      userId: ctx.state.auth.user.id,
      rejectOnEmpty: true,
    });
    authorize(ctx.state.auth.user, "read", document);
    const user = ctx.state.auth.user;
    const allowed =
      process.env.RUIMA_SAFE_MODE !== "true" &&
      (!!can(user, "download", document) ||
        (await validatePrintSession(
          user,
          document.id,
          ctx.input.body.approvalId,
          ctx.input.body.printSession
        )));
    await recordAudit(identityFromContext(ctx)!, {
      operation: "browser.print",
      result: result === "allowed" && allowed ? "allowed" : "denied",
      targetIds: [documentId],
      clientReported: true,
      reason: "client_reported",
    });
    ctx.body = { success: true };
  }
);

/** Query metadata with workspace isolation and server-side pagination. */
async function queryAudit(
  ctx: APIContext<z.infer<typeof listSchema>>,
  detail = false
) {
  const input = ctx.input.body;
  const user = ctx.state.auth.user;
  const where: WhereOptions<Event> = {
    name: "security.audit",
    teamId: user.teamId,
  };
  const conditions: WhereOptions<Event>[] = [];
  if (input.after && input.before && input.after > input.before) {
    throw InvalidRequestError("开始时间不能晚于结束时间");
  }
  if (input.userId) {
    where.actorId = input.userId;
  }
  if (input.after || input.before) {
    where.createdAt = {
      ...(input.after ? { [Op.gte]: new Date(input.after) } : {}),
      ...(input.before ? { [Op.lte]: new Date(input.before) } : {}),
    };
  }
  const data = Object.fromEntries(
    [
      "channel",
      "operation",
      "result",
      "riskType",
      "format",
      "fileOperationId",
      "approvalId",
      "traceId",
      "authorizationMode",
      "resourceId",
    ].flatMap((key) => {
      const value = input[key as keyof typeof input];
      return value ? [[key, value]] : [];
    })
  );
  if (Object.keys(data).length) {
    conditions.push({
      data: { [Op.contains]: data } as WhereAttributeHashValue<Event["data"]>,
    });
  }
  if (input.category === "export") {
    conditions.push({
      [Op.or]: [
        "export.",
        "documents.export",
        "collections.export",
        "fileOperations.redirect",
      ].map((prefix) => ({ "data.operation": { [Op.like]: `${prefix}%` } })),
    });
  }
  if (input.category === "approval") {
    conditions.push({ "data.operation": { [Op.like]: "exportApproval.%" } });
  }
  if (input.category === "exceptions") {
    conditions.push({
      [Op.or]: [
        { "data.result": { [Op.in]: ["denied", "failed"] } },
        { "data.riskType": { [Op.ne]: null } },
      ],
    });
  }
  if (input.query) {
    const people = await User.findAll({
      where: {
        teamId: user.teamId,
        name: { [Op.iLike]: `%${input.query.replace(/[\\%_]/g, "\\$&")}%` },
      },
      attributes: ["id"],
    });
    const docs = await Document.withMembershipScope(user.id).findAll({
      where: {
        teamId: user.teamId,
        title: { [Op.iLike]: `%${input.query.replace(/[\\%_]/g, "\\$&")}%` },
      },
      attributes: { exclude: ["content", "state", "text"] },
    });
    const ids = docs
      .filter((doc) => can(user, "read", doc))
      .map((doc) => doc.id);
    conditions.push({
      [Op.or]: [
        { actorId: { [Op.in]: people.map((person) => person.id) } },
        ...ids.map((id) => ({
          data: {
            [Op.contains]: { targetIds: [id] },
          } as WhereAttributeHashValue<Event["data"]>,
        })),
        { "data.resourceId": { [Op.in]: ids } },
      ],
    });
  }
  let root: Event | null = null;
  if (detail) {
    if (!input.id) {
      throw InvalidRequestError("缺少审计记录编号");
    }
    root = await Event.findOne({
      where: { id: input.id, teamId: user.teamId, name: "security.audit" },
      rejectOnEmpty: true,
    });
    const taskId = root.data?.fileOperationId;
    const approvalId = root.data?.approvalId;
    conditions.push({
      [Op.or]: [
        { id: root.id },
        { "data.traceId": root.data?.traceId ?? "" },
        ...(taskId ? [{ "data.fileOperationId": taskId }] : []),
        ...(approvalId ? [{ "data.approvalId": approvalId }] : []),
      ],
    });
  }
  const queryWhere: WhereOptions<Event> = { [Op.and]: [where, ...conditions] };
  const { rows, count } = await Event.findAndCountAll({
    where: queryWhere,
    order: [
      ["createdAt", "DESC"],
      ["id", "DESC"],
    ],
    offset: input.offset,
    limit: input.limit,
  });
  const presented = await auditRows(rows, user);
  if (!detail || !root) {
    ctx.body = {
      data: presented,
      pagination: { total: count, offset: input.offset, limit: input.limit },
    };
    return;
  }
  const task = root.data?.fileOperationId
    ? await FileOperation.findOne({
        where: { id: root.data.fileOperationId, teamId: user.teamId },
      })
    : null;
  const versionManifest: { id: string; revision: number; updatedAt: string }[] =
    task?.options?.documentVersions ??
    root.data?.documentVersions ??
    rows.find((row) => row.data?.documentVersions)?.data?.documentVersions ??
    [];
  const ids: string[] = versionManifest.length
    ? versionManifest.map((item) => item.id)
    : (task?.options?.exportedDocumentIds ?? []);
  const pageIds = ids.slice(input.manifestOffset, input.manifestOffset + 50);
  const documents = await Document.withMembershipScope(user.id).findAll({
    where: { id: pageIds, teamId: user.teamId },
    attributes: { exclude: ["content", "state", "text"] },
  });
  const labels = new Map(
    documents
      .filter((doc) => can(user, "read", doc))
      .map((doc) => [doc.id, { title: doc.title, url: doc.path }])
  );
  const manifest = pageIds.map((id) => ({
    id,
    ...versionManifest.find((item) => item.id === id),
    ...(labels.get(id) ?? { title: "无权查看、已删除或历史未记录" }),
  }));
  ctx.body = {
    data: {
      events: presented,
      task: task
        ? {
            id: task.id,
            state: task.state,
            format: task.format,
            size: task.size,
          }
        : null,
      manifest,
      manifestTotal: ids.length,
    },
    pagination: { total: count, offset: input.offset, limit: input.limit },
  };
}

router.post(
  "securityAudit.list",
  auth({ role: UserRole.Admin }),
  validate(listSchema),
  async (ctx: APIContext<z.infer<typeof listSchema>>) => queryAudit(ctx)
);
router.post(
  "securityAudit.info",
  auth({ role: UserRole.Admin }),
  validate(listSchema),
  async (ctx: APIContext<z.infer<typeof listSchema>>) => queryAudit(ctx, true)
);
export default router;
