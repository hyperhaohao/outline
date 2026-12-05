import Router from "@koa/router";
import type { z } from "zod";
import { UserRole } from "@shared/types";
import type { FindOptions, WhereAttributeHash, WhereOptions } from "sequelize";
import { Op } from "sequelize";
import { randomString } from "@shared/random";
import { errToId } from "@shared/utils/error";
import { QueryNotices, TeamPreference } from "@shared/types";
import {
  AuthenticationError,
  AuthorizationError,
  InvalidRequestError,
  NotFoundError,
} from "@server/errors";
import ShareSubscriptionConfirmEmail from "@server/emails/templates/ShareSubscriptionConfirmEmail";
import auth from "@server/middlewares/authentication";
import { rateLimiter } from "@server/middlewares/rateLimiter";
import { transaction } from "@server/middlewares/transaction";
import validate from "@server/middlewares/validate";
import {
  Document,
  User,
  Share,
  Team,
  Collection,
  ShareSubscription,
} from "@server/models";
import ShareSubscriptionHelper from "@server/models/helpers/ShareSubscriptionHelper";
import { authorize, cannot } from "@server/policies";
import {
  presentShare,
  presentPolicies,
  presentPublicTeam,
  presentCollection,
  presentDocument,
} from "@server/presenters";
import type { APIContext } from "@server/types";
import { RateLimiterStrategy } from "@server/utils/RateLimiter";
import { getTeamFromContext } from "@server/utils/passport";
import { QueryHelper } from "@server/storage/QueryHelper";
import pagination from "../middlewares/pagination";
import * as T from "./schema";
import {
  loadPublicShare,
  loadShareWithParent,
} from "@server/commands/shareLoader";
import env from "@server/env";
import {
  canManagePublicShare,
  publicShareManifest,
} from "@server/security/publicSharing";
import { identityFromContext, recordAudit } from "@server/security/audit";
import { afterCommit } from "@server/storage/transaction";
import { safeEqual } from "@server/utils/crypto";

const router = new Router();

router.post(
  "shares.preview",
  auth({ role: UserRole.Admin }),
  validate(T.SharesPreviewSchema),
  async (ctx: APIContext<z.infer<typeof T.SharesPreviewSchema>>) => {
    const { user } = ctx.state.auth;
    const input = ctx.input.body;
    const resource = input.documentId
      ? await Document.findByPk(input.documentId, {
          userId: user.id,
          rejectOnEmpty: true,
        })
      : await Collection.findByPk(input.collectionId!, {
          userId: user.id,
          rejectOnEmpty: true,
        });
    const manifest = await publicShareManifest(
      user,
      resource,
      input.includeChildDocuments
    );
    if (manifest.length > 10000) {
      throw InvalidRequestError("公开范围不能超过10000篇");
    }
    ctx.body = {
      data: {
        total: manifest.length,
        manifest: manifest.slice(input.offset, input.offset + 50),
      },
    };
  }
);

router.post(
  "shares.info",
  auth({ optional: true }),
  validate(T.SharesInfoSchema),
  async (ctx: APIContext<T.SharesInfoReq>) => {
    const { id, collectionId, documentId } = ctx.input.body;
    const { user } = ctx.state.auth;

    // only public link loads will send "id".
    if (id) {
      const teamFromCtx = await getTeamFromContext(ctx, {
        includeOAuthState: false,
      });
      let { share, sharedTree, collection, document } = await loadPublicShare({
        user: ctx.state.auth?.user,
        authenticationType: ctx.state.auth?.type,
        id,
        collectionId,
        documentId,
        teamId: teamFromCtx?.id,
      });

      // reload with membership scope if user is authenticated
      if (user) {
        [collection, document] = await Promise.all([
          collection
            ? Collection.findByPk(collection.id, { userId: user.id })
            : null,
          document ? Document.findByPk(document.id, { userId: user.id }) : null,
        ]);
      }

      const team = teamFromCtx?.id === share.teamId ? teamFromCtx : share.team;

      const [serializedCollection, serializedDocument] = await Promise.all([
        collection
          ? presentCollection(ctx, collection, {
              isPublic: cannot(user, "read", collection),
              shareId: share.id,
              includeUpdatedAt: share.showLastUpdated,
            })
          : Promise.resolve(null),
        document
          ? presentDocument(ctx, document, {
              isPublic: cannot(user, "read", document),
              shareId: share.id,
              includeUpdatedAt: share.showLastUpdated,
            })
          : Promise.resolve(null),
      ]);
      const serializedTeam = presentPublicTeam(
        team,
        !!team.getPreference(TeamPreference.PublicBranding)
      );

      ctx.body = {
        data: {
          shares: [
            presentShare(share, {
              isAdmin: user?.isAdmin ?? false,
              isPublic: cannot(user, "read", share),
            }),
          ],
          sharedTree,
          team: serializedTeam,
          collection: serializedCollection,
          document: serializedDocument,
        },
        policies: presentPolicies(user, [share]),
      };
      return;
    }

    // load share with parent for displaying in the share popovers.

    if (!user) {
      throw AuthenticationError("Authentication required");
    }

    try {
      const { share, parentShare } = await loadShareWithParent({
        collectionId,
        documentId,
        user,
      });

      const shares = [share, parentShare].filter(Boolean) as Share[];
      if (!shares.length) {
        throw NotFoundError();
      }

      ctx.body = {
        data: {
          shares: shares.map((s) =>
            presentShare(s, { isAdmin: user.isAdmin ?? false })
          ),
        },
        policies: presentPolicies(user, shares),
      };
    } catch (err) {
      if (errToId(err) === "not_found") {
        ctx.response.status = 204;
        return;
      }
      throw err;
    }
  }
);

router.post(
  "shares.list",
  auth(),
  pagination(),
  validate(T.SharesListSchema),
  async (ctx: APIContext<T.SharesListReq>) => {
    const { sort, direction, query } = ctx.input.body;
    const { user } = ctx.state.auth;
    authorize(user, "listShares", user.team);
    const collectionIds = await user.collectionIds();

    const collectionWhere: WhereAttributeHash<Share> = {
      "$collection.id$": collectionIds,
      "$collection.teamId$": user.teamId,
    };

    const documentWhere: WhereAttributeHash<Share> = {
      "$document.teamId$": user.teamId,
      "$document.collectionId$": collectionIds,
    };

    if (query) {
      collectionWhere["$collection.name$"] = {
        [Op.iLike]: QueryHelper.likeContains(query),
      };
      documentWhere["$document.title$"] = {
        [Op.iLike]: QueryHelper.likeContains(query),
      };
    }

    const shareWhere: WhereOptions<Share> = {
      teamId: user.teamId,
      userId: user.id,
      audience: "public",
      published: true,
      publicAccessVersion: 1,
      revokedAt: {
        [Op.is]: null,
      },
    };

    if (user.isAdmin) {
      delete shareWhere.userId;
    }

    const options: FindOptions = {
      where: {
        ...shareWhere,
        [Op.or]: [collectionWhere, documentWhere],
      },
      include: [
        {
          model: Collection.scope({
            method: ["withMembership", user.id],
          }),
          as: "collection",
          required: false,
        },
        {
          // Memberships are needed to compute the share policies.
          model: Document.scope([
            "defaultScope",
            { method: ["withMembership", user.id] },
          ]),
          required: false,
          paranoid: true,
          as: "document",
        },
        {
          model: User,
          required: false,
          as: "user",
        },
        {
          model: Team,
          required: true,
          as: "team",
        },
      ],
      subQuery: false,
    };

    const [shares, total] = await Promise.all([
      Share.unscoped().findAll({
        ...options,
        order: [[sort, direction]],
        offset: ctx.state.pagination.offset,
        limit: ctx.state.pagination.limit,
      }),
      Share.count(options),
    ]);

    ctx.body = {
      pagination: { ...ctx.state.pagination, total },
      data: shares.map((share) =>
        presentShare(share, { isAdmin: user.isAdmin })
      ),
      policies: presentPolicies(user, shares),
    };
  }
);

router.post(
  "shares.create",
  rateLimiter(RateLimiterStrategy.TwentyFivePerMinute),
  auth(),
  validate(T.SharesCreateSchema),
  transaction(),
  async (ctx: APIContext<T.SharesCreateReq>) => {
    const {
      collectionId,
      documentId,
      published,
      urlId,
      allowIndexing,
      allowSubscriptions,
      showLastUpdated,
      showTOC,
      expiresAt,
    } = ctx.input.body;
    const { user } = ctx.state.auth;
    authorize(user, "createShare", user.team);
    if (
      !user.isAdmin ||
      ctx.input.body.audience === "workspace" ||
      process.env.RUIMA_SAFE_MODE === "true"
    ) {
      throw AuthorizationError(
        "仅工作区管理员可管理公开分享；内部链接请直接复制资料地址"
      );
    }
    if (allowIndexing || allowSubscriptions) {
      throw InvalidRequestError("公开分享暂不开放搜索引擎索引或订阅");
    }

    const collection = collectionId
      ? await Collection.findByPk(collectionId, {
          userId: user.id,
        })
      : null;
    const document = documentId
      ? await Document.findByPk(documentId, {
          userId: user.id,
        })
      : null;

    if (documentId && !document) {
      throw NotFoundError();
    }
    if (collectionId && !collection) {
      throw NotFoundError();
    }

    if (document) {
      authorize(user, "read", document);
    }
    if (collection) {
      authorize(user, "read", collection);
    }

    if (!canManagePublicShare(user, document ?? collection)) {
      throw AuthorizationError("没有此资料的公开分享管理权限");
    }
    const includeChildren =
      !!collection ||
      (ctx.input.body.includeChildDocuments ??
        !!(
          document &&
          (await document.findAllChildDocumentIds({ archivedAt: null })).length
        ));
    const manifest = await publicShareManifest(
      user,
      (document ?? collection)!,
      includeChildren
    );
    if (manifest.length > 10000) {
      throw InvalidRequestError("公开范围不能超过10000篇");
    }
    // 资源级串行化避免同时创建多个链接；不阻塞独立审计事务的外键校验。
    if (document) {
      await Document.unscoped().findOne({
        where: { id: document.id },
        attributes: ["id"],
        transaction: ctx.state.transaction,
        lock: ctx.state.transaction.LOCK.NO_KEY_UPDATE,
      });
    } else if (collection) {
      await Collection.unscoped().findOne({
        where: { id: collection.id },
        attributes: ["id"],
        transaction: ctx.state.transaction,
        lock: ctx.state.transaction.LOCK.NO_KEY_UPDATE,
      });
    }
    const [share] = await Share.findOrCreateWithCtx(ctx, {
      where: {
        collectionId: collectionId ?? null,
        documentId: documentId ?? null,
        teamId: user.teamId,
        revokedAt: null,
        audience: "public",
        publicAccessVersion: 1,
      },
      defaults: {
        userId: user.id,
        published,
        audience: "public",
        publicAccessVersion: 1,
        internalEnabled: false,
        includeChildDocuments: includeChildren,

        allowIndexing: false,
        allowSubscriptions: false,
        showLastUpdated,
        showTOC,
        expiresAt:
          expiresAt === undefined ? user.team.defaultShareExpiresAt : expiresAt,
        urlId,
      },
    });

    await share.update(
      {
        published,
        userId: user.id,
        includeChildDocuments: includeChildren,
      },
      { transaction: ctx.state.transaction }
    );
    await auditShare(ctx, share, "shares.create");
    if (share.published) {
      authorize(user, "share", user.team);
      if (document) {
        authorize(user, "share", document);
      }
      if (collection) {
        authorize(user, "share", collection);
      }
    }

    share.team = user.team;
    share.user = user;
    share.collection = collection;
    share.document = document;

    ctx.body = {
      data: presentShare(share),
      policies: presentPolicies(user, [share]),
    };
  }
);

router.post(
  "shares.update",
  auth(),
  validate(T.SharesUpdateSchema),
  transaction(),
  async (ctx: APIContext<T.SharesUpdateReq>) => {
    const {
      id,
      includeChildDocuments,
      published,
      urlId,
      allowIndexing,
      allowSubscriptions,
      showLastUpdated,
      showTOC,
      expiresAt,
      title,
      iconUrl,
    } = ctx.input.body;

    const { user } = ctx.state.auth;
    if (
      !user.isAdmin ||
      ctx.input.body.audience === "workspace" ||
      process.env.RUIMA_SAFE_MODE === "true"
    ) {
      throw AuthorizationError(
        "仅工作区管理员可管理公开分享；内部链接请直接复制资料地址"
      );
    }
    if (allowIndexing || allowSubscriptions) {
      throw InvalidRequestError("公开分享暂不开放搜索引擎索引或订阅");
    }

    // fetch the share with document and collection.
    const share = await Share.scope({
      method: ["withCollectionPermissions", user.id],
    }).findByPk(id);

    authorize(user, "update", share);

    if (share.audience !== "public" || share.publicAccessVersion !== 1) {
      throw InvalidRequestError(
        "历史链接不能直接转换为公开分享，请建立新的公开链接"
      );
    }
    if (published !== undefined) {
      share.published = published;
      if (published) {
        share.userId = user.id;
      }
    }
    if (includeChildDocuments !== undefined) {
      share.includeChildDocuments =
        !!share.collectionId || includeChildDocuments;
    }
    if (expiresAt !== undefined) {
      share.expiresAt = expiresAt;
    }

    if (urlId !== undefined) {
      share.urlId = urlId;
    }

    if (allowIndexing !== undefined) {
      share.allowIndexing = allowIndexing;
    }
    if (allowSubscriptions !== undefined) {
      share.allowSubscriptions = allowSubscriptions;
    }
    if (showLastUpdated !== undefined) {
      share.showLastUpdated = showLastUpdated;
    }
    if (showTOC !== undefined) {
      share.showTOC = showTOC;
    }

    if (title !== undefined) {
      share.title = title || null;
    }

    if (iconUrl !== undefined) {
      share.iconUrl = iconUrl || null;
    }

    await auditShare(ctx, share, "shares.update");
    share.allowIndexing = false;
    share.allowSubscriptions = false;
    await share.saveWithCtx(ctx);

    ctx.body = {
      data: presentShare(share, { isAdmin: user.isAdmin }),
      policies: presentPolicies(user, [share]),
    };
  }
);

router.post(
  "shares.revoke",
  auth(),
  validate(T.SharesRevokeSchema),
  transaction(),
  async (ctx: APIContext<T.SharesRevokeReq>) => {
    const { id } = ctx.input.body;
    const { user } = ctx.state.auth;
    const share = await Share.scope({
      method: ["withCollectionPermissions", user.id],
    }).findByPk(id);

    if (!share?.collection && !share?.document) {
      throw NotFoundError();
    }

    authorize(user, "revoke", share);

    await auditShare(ctx, share, "shares.revoke");
    await share.revoke(ctx);

    ctx.body = {
      success: true,
    };
  }
);

router.get("shares.sitemap", () => {
  throw NotFoundError("内部分享不提供公开站点地图");
});

router.post(
  "shares.subscribe",
  rateLimiter(RateLimiterStrategy.TenPerHour),
  validate(T.SharesSubscribeSchema),
  transaction(),
  async (ctx: APIContext<T.SharesSubscribeReq>) => {
    if (!env.EMAIL_ENABLED) {
      throw InvalidRequestError("Email is not configured");
    }

    const { shareId, documentId, email } = ctx.input.body;
    const { transaction } = ctx.state;
    const team = await getTeamFromContext(ctx, { includeOAuthState: false });

    // Validate the share exists and is published
    const { share, document } = await loadPublicShare({
      user: ctx.state.auth?.user,
      authenticationType: ctx.state.auth?.type,
      id: shareId,
      documentId,
      teamId: team?.id,
    });

    if (!share.allowSubscriptions) {
      throw InvalidRequestError("Subscriptions are not enabled for this share");
    }

    const emailFingerprint = ShareSubscription.normalizeEmailFingerprint(email);

    const existing = await ShareSubscription.findOne({
      where: { shareId: share.id, documentId, emailFingerprint },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    let subscription: ShareSubscription;

    if (existing) {
      // Already confirmed and active — return success silently
      if (existing.isConfirmed && !existing.isUnsubscribed) {
        ctx.body = { success: true };
        return;
      }

      // Unsubscribed — allow re-subscribe with new confirmation
      if (existing.isUnsubscribed) {
        existing.unsubscribedAt = null;
        existing.confirmedAt = null;
        existing.lastNotifiedAt = null;
        existing.secret = randomString(32);
        existing.email = email;
        await existing.save({ transaction });
      } else if (!existing.canResendConfirmation) {
        // Confirmation was sent recently, not yet confirmed — don't spam
        ctx.body = { success: true };
        return;
      } else {
        // Expired or stale unconfirmed — regenerate
        existing.secret = randomString(32);
        existing.email = email;
        await existing.save({ transaction });
      }

      subscription = existing;
    } else {
      subscription = await ShareSubscription.create(
        {
          shareId: share.id,
          documentId,
          email,
          emailFingerprint,
          secret: randomString(32),
          ipAddress: ctx.request.ip,
        },
        { transaction }
      );
    }

    const confirmUrl = ShareSubscriptionHelper.confirmUrl(subscription);
    const usePublicBranding =
      share.team?.getPreference(TeamPreference.PublicBranding) ?? false;
    await new ShareSubscriptionConfirmEmail({
      to: email,
      documentTitle: document?.displayTitle ?? "",
      confirmUrl,
      teamName: usePublicBranding ? share.team?.name : undefined,
    }).schedule();

    ctx.body = { success: true };
  }
);

router.get(
  "shares.confirmSubscription",
  rateLimiter(RateLimiterStrategy.TenPerMinute),
  validate(T.SharesConfirmSubscriptionSchema),
  transaction(),
  async (ctx: APIContext<T.SharesConfirmSubscriptionReq>) => {
    const { id, token, follow } = ctx.input.query;
    const { transaction } = ctx.state;

    // Anti-prefetch: prevent email clients from pre-fetching the link
    if (!follow) {
      return ctx.redirectOnClient(ctx.request.href + "&follow=true");
    }

    const subscription = await ShareSubscription.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!subscription || subscription.isUnsubscribed) {
      ctx.redirect(`${env.URL}?notice=invalid-auth`);
      return;
    }

    const share = await Share.findByPk(subscription.shareId);

    if (!share?.allowSubscriptions) {
      ctx.redirect(`${env.URL}?notice=invalid-auth`);
      return;
    }

    const expectedToken = ShareSubscription.generateConfirmToken(subscription);

    if (!safeEqual(token, expectedToken)) {
      ctx.redirect(`${env.URL}?notice=invalid-auth`);
      return;
    }

    if (subscription.isTokenExpired && !subscription.isConfirmed) {
      ctx.redirect(`${env.URL}?notice=expired-token`);
      return;
    }

    subscription.confirmedAt = new Date();
    await subscription.save({ transaction });

    let redirectUrl = share?.canonicalUrl ?? env.URL;

    if (
      subscription.documentId &&
      subscription.documentId !== share.documentId
    ) {
      const doc = await Document.findByPk(subscription.documentId);
      if (doc?.path) {
        redirectUrl = `${redirectUrl.replace(/\/$/, "")}${doc.path}`;
      }
    }

    ctx.redirect(`${redirectUrl}?notice=${QueryNotices.Subscribed}`);
  }
);

/**
 * Marks the share subscription in the request as unsubscribed, if the token is
 * valid.
 *
 * @param ctx The request context.
 * @returns The updated subscription, or undefined if the token is not valid.
 */
const unsubscribeShare = async (ctx: APIContext<T.SharesUnsubscribeReq>) => {
  const { id, token } = ctx.input.query;
  const { transaction } = ctx.state;

  const subscription = await ShareSubscription.findByPk(id, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!subscription) {
    return;
  }

  const expectedToken =
    ShareSubscription.generateUnsubscribeToken(subscription);

  if (!safeEqual(token, expectedToken)) {
    return;
  }

  subscription.unsubscribedAt = new Date();
  await subscription.save({ transaction });
  return subscription;
};

router.get(
  "shares.unsubscribe",
  validate(T.SharesUnsubscribeSchema),
  transaction(),
  async (ctx: APIContext<T.SharesUnsubscribeReq>) => {
    const { follow } = ctx.input.query;

    // Anti-prefetch: prevent email clients from pre-fetching the link
    if (!follow) {
      return ctx.redirectOnClient(ctx.request.href + "&follow=true");
    }

    const subscription = await unsubscribeShare(ctx);
    if (!subscription) {
      ctx.redirect(`${env.URL}?notice=invalid-auth`);
      return;
    }

    const share = await Share.findByPk(subscription.shareId);
    const shareUrl = share?.canonicalUrl ?? env.URL;
    ctx.redirect(`${shareUrl}?notice=${QueryNotices.Unsubscribed}`);
  }
);

// Supports RFC 8058 one-click unsubscribe from the List-Unsubscribe header.
router.post(
  "shares.unsubscribe",
  validate(T.SharesUnsubscribeSchema),
  transaction(),
  async (ctx: APIContext<T.SharesUnsubscribeReq>) => {
    const subscription = await unsubscribeShare(ctx);
    if (!subscription) {
      throw AuthenticationError("Invalid unsubscribe token");
    }

    ctx.body = {
      success: true,
    };
  }
);

export default router;

/** Record the request before commit and the outcome only after its transaction commits. */
async function auditShare(ctx: APIContext, share: Share, operation: string) {
  const identity = identityFromContext(ctx)!;
  const metadata = {
    shareId: share.id,
    sharePublished: share.published,
    includeChildDocuments: share.includeChildDocuments,
    expiresAt: share.expiresAt?.toISOString() ?? null,
    operation,
    resourceId: share.documentId ?? share.collectionId ?? share.teamId,
    resourceType: share.documentId
      ? ("document" as const)
      : ("collection" as const),
    targetIds: [
      share.id,
      share.documentId ?? share.collectionId ?? share.teamId,
    ],
    reason: share.includeChildDocuments
      ? "includes_descendants"
      : "single_resource",
  };
  await recordAudit(identity, { ...metadata, result: "attempt" }, true);
  await afterCommit(ctx.state.transaction, async () => {
    await recordAudit(identity, { ...metadata, result: "complete" });
  });
}
