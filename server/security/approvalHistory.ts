import type { APIContext, AppContext } from "@server/types";
import {
  ExportApproval,
  ExportApprovalHistory,
  FileOperation,
} from "@server/models";
import { sequelize } from "@server/storage/database";
import {
  approvalManifest,
  approvalManifestDigest,
} from "./exportApprovalManifest";
import { loadApprovalUser } from "./exportApprovalAuthorization";

/** Reconcile a denied operation only after its business transaction rolled back. */
export async function reconcileFailedApproval(ctx: AppContext): Promise<void> {
  const body = ctx.request.body;
  if (!body || typeof body !== "object") {
    return;
  }
  const input = body as { id?: string; approvalId?: string };
  const operation = ctx.path.split("/").pop() ?? "";
  let id = input.approvalId;
  if (operation.startsWith("exportApprovals.")) {
    id = input.id ?? id;
  }
  if (operation === "fileOperations.redirect") {
    const taskId = input.id ?? ctx.query.id;
    if (typeof taskId === "string") {
      const task = await FileOperation.findOne({
        where: { id: taskId, teamId: ctx.state.auth.user.teamId },
      });
      if (task?.userId === ctx.state.auth.user.id) {
        id = task.options?.approvalId;
      }
    }
  }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return;
  }
  const approval = await ExportApproval.findOne({
    where: { id, teamId: ctx.state.auth.user.teamId },
  });
  if (
    !approval ||
    (!ctx.state.auth.user.isAdmin && approval.userId !== ctx.state.auth.user.id)
  ) {
    return;
  }
  await observeApprovalState(approval, true);
}

/** Record an approval transition in the exact transaction that changes it. */
export async function appendApprovalHistory(
  ctx: APIContext,
  approval: ExportApproval,
  action: string,
  previousStatus: string | null,
  response: string | null = null
) {
  if (!ctx.state.transaction) {
    throw new Error("Approval history requires a transaction");
  }
  await ExportApprovalHistory.create(
    {
      teamId: approval.teamId,
      approvalId: approval.id,
      actorId: ctx.state.auth.user.id,
      actorName: ctx.state.auth.user.name,
      action,
      previousStatus,
      status: approval.status,
      response,
      fileOperationId: approval.fileOperationId,
      effectiveAt: new Date(),
    },
    { transaction: ctx.state.transaction }
  );
}

/** Persist expiry and discovered permission/version invalidation only once. */
export async function observeApprovalState(
  source: ExportApproval,
  checkVersions = false
): Promise<void> {
  if (!["approved", "consumed"].includes(source.status)) {
    return;
  }
  await sequelize.transaction(async (transaction) => {
    const approval = await ExportApproval.findByPk(source.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
      rejectOnEmpty: true,
    });
    if (!["approved", "consumed"].includes(approval.status)) {
      return;
    }
    let status: "expired" | "invalidated" | undefined;
    if (approval.expiresAt && approval.expiresAt.getTime() <= Date.now()) {
      status = "expired";
    } else if (checkVersions) {
      try {
        const user = await loadApprovalUser(approval.userId);
        const current = await approvalManifest(
          user,
          approval.resourceType,
          approval.resourceId,
          approval.includeChildDocuments,
          transaction
        );
        if (approvalManifestDigest(current) !== approval.manifestDigest) {
          status = "invalidated";
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "status" in error &&
          Number(error.status) < 500
        ) {
          status = "invalidated";
        } else {
          throw error;
        }
      }
    }
    if (!status) {
      return;
    }
    const previousStatus = approval.status;
    await approval.update({ status }, { transaction });
    await ExportApprovalHistory.create(
      {
        teamId: approval.teamId,
        approvalId: approval.id,
        actorId: approval.userId,
        actorName: "系统",
        action: status,
        previousStatus,
        status,
        response: null,
        fileOperationId: approval.fileOperationId,
        effectiveAt:
          status === "expired"
            ? (approval.expiresAt ?? new Date())
            : new Date(),
      },
      { transaction }
    );
    source.status = status;
  });
}
