import { Document, Collection, Event, User } from "@server/models";
import { Op } from "sequelize";
import { can } from "@server/policies";

/** Resolve labels in batches without granting access to audited documents. */
export async function auditRows(events: Event[], viewer: User) {
  const transferIds = [
    ...new Set(events.map((event) => event.data?.transferId).filter(Boolean)),
  ];
  const terminalEvents = transferIds.length
    ? await Event.findAll({
        where: {
          name: "security.audit",
          teamId: viewer.teamId,
          "data.operation": "export.download",
          "data.transferId": { [Op.in]: transferIds },
          "data.result": { [Op.in]: ["complete", "failed"] },
        },
        attributes: ["data"],
      })
    : [];
  const confirmedTransfers = new Set(
    terminalEvents.map((event) => event.data?.transferId)
  );
  const actors = await User.findAll({
    where: {
      teamId: viewer.teamId,
      id: [
        ...new Set(
          events
            .map((event) => event.actorId)
            .filter((id): id is string => !!id)
        ),
      ],
    },
    attributes: ["id", "name"],
    paranoid: false,
  });
  const names = new Map(actors.map((actor) => [actor.id, actor.name]));
  const ids = [
    ...new Set(
      events.flatMap((event) => [
        ...(event.data?.targetIds ?? []),
        ...(event.data?.resourceId ? [event.data.resourceId] : []),
      ])
    ),
  ].filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id));
  const documents = await Document.withMembershipScope(viewer.id).findAll({
    where: { id: ids, teamId: viewer.teamId },
    attributes: { exclude: ["content", "state", "text"] },
  });
  const labels = new Map(
    documents
      .filter((document) => can(viewer, "read", document))
      .map((document) => [
        document.id,
        { id: document.id, title: document.title, url: document.path },
      ])
  );
  const collections = await Collection.scope({
    method: ["withMembership", viewer.id],
  }).findAll({ where: { id: ids, teamId: viewer.teamId } });
  for (const collection of collections) {
    if (can(viewer, "readDocument", collection)) {
      labels.set(collection.id, {
        id: collection.id,
        title: collection.name,
        url: collection.path,
      });
    }
  }
  if (ids.includes(viewer.teamId)) {
    labels.set(viewer.teamId, {
      id: viewer.teamId,
      title: viewer.team?.name ?? "工作区",
      url: "/",
    });
  }
  return events.map((event) => ({
    id: event.id,
    time: event.createdAt,
    userId: event.actorId,
    ip: event.ip,
    ...event.data,
    transferConfirmed: confirmedTransfers.has(event.data?.transferId),
    actorName:
      event.data?.actorName ?? names.get(event.actorId ?? "") ?? "历史账号",
    targets: [
      ...(event.data?.resourceId ? [event.data.resourceId] : []),
      ...(event.data?.targetIds ?? []),
    ]
      .filter((id, index, all) => all.indexOf(id) === index)
      .map(
        (id) =>
          labels.get(id) ?? {
            id,
            title: "无权查看、已删除或历史未记录",
            url: undefined,
          }
      ),
  }));
}
