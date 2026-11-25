import { CollectionPermission, UserRole } from "@shared/types";
import { Share, UserMembership } from "@server/models";
import {
  buildAdmin,
  buildCollection,
  buildDocument,
  buildPersonalCollection,
  buildTeam,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();

describe("内部分享与1.13过期字段兼容", () => {
  it("允许有效内部分享，过期后拒绝，并可由创建者清除期限", async () => {
    const { owner, employee, document } = await fixture();
    const future = new Date(Date.now() + 3600000).toISOString();
    const created = await server.post("/api/shares.create", owner, {
      body: { documentId: document.id, enabled: true, expiresAt: future },
    });
    expect(created.status).toBe(200);
    const { data } = await created.json();
    const share = await Share.findByPk(data.id, { rejectOnEmpty: true });
    expect(share.published).toBe(false);
    expect(share.expiresAt?.toISOString()).toBe(future);
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: document.id, shareId: share.id },
        })
      ).status
    ).toBe(200);
    await share.update({ expiresAt: new Date(Date.now() - 1000) });
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: document.id, shareId: share.id },
        })
      ).status
    ).not.toBe(200);
    expect(
      (
        await server.post("/api/shares.update", owner, {
          body: { id: share.id, expiresAt: null },
        })
      ).status
    ).toBe(200);
    await share.reload();
    expect(share.expiresAt).toBeNull();
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: document.id, shareId: share.id },
        })
      ).status
    ).toBe(200);
  });

  it("文档可继承有效集合内部分享，过期集合分享不再作为父分享返回", async () => {
    const { owner, employee, team, admin } = await fixture();
    const collection = await buildCollection({
      teamId: team.id,
      userId: admin.id,
      sharing: true,
      permission: null,
    });
    await UserMembership.create({
      collectionId: collection.id,
      userId: owner.id,
      permission: CollectionPermission.Admin,
      createdById: admin.id,
    });
    const document = await buildDocument({
      teamId: team.id,
      userId: admin.id,
      collectionId: collection.id,
    });
    await collection.addDocumentToStructure(document);
    const created = await server.post("/api/shares.create", owner, {
      body: { collectionId: collection.id, enabled: true },
    });
    expect(created.status).toBe(200);
    const { data } = await created.json();
    const info = await server.post("/api/shares.info", owner, {
      body: { documentId: document.id },
    });
    expect(info.status).toBe(200);
    expect(
      (await info.json()).data.shares.map((share: { id: string }) => share.id)
    ).toContain(data.id);
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: document.id, shareId: data.id },
        })
      ).status
    ).toBe(200);
    const share = await Share.findByPk(data.id, { rejectOnEmpty: true });
    await share.update({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await server.post("/api/shares.info", owner, {
      body: { documentId: document.id },
    });
    expect(expired.status).toBe(204);
  });
});

/** 测试身份与文档完全合成，不使用生产人员或资料。 */
async function fixture() {
  const team = await buildTeam({ sharing: true });
  const owner = await buildUser({ teamId: team.id, role: UserRole.Viewer });
  const employee = await buildUser({ teamId: team.id, role: UserRole.Member });
  const admin = await buildAdmin({ teamId: team.id });
  const personal = await buildPersonalCollection(owner, { sharing: true });
  const document = await buildDocument({
    userId: owner.id,
    teamId: team.id,
    collectionId: personal.id,
  });
  return { team, owner, employee, admin, personal, document };
}

describe("登录内部分享的资源边界", () => {
  it("Viewer可分享本人文档，分享标记不会被旧匿名加载器读取", async () => {
    const { owner, document } = await fixture();
    const response = await server.post("/api/shares.create", owner, {
      body: { documentId: document.id, audience: "workspace", enabled: true },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({
      audience: "workspace",
      enabled: true,
      published: false,
      includeChildDocuments: false,
    });
    const saved = await Share.findByPk(body.data.id, { rejectOnEmpty: true });
    expect(saved.published).toBe(false);
  });
  it("仅有效员工凭链接可读，直接文档读取权没有被扩大", async () => {
    const { owner, employee, document } = await fixture();
    const created = await server.post("/api/shares.create", owner, {
      body: { documentId: document.id, enabled: true },
    });
    const { data } = await created.json();
    const anonymous = await server.post("/api/shares.info", {
      body: { id: data.id },
    });
    expect(anonymous.status).toBe(401);
    const shared = await server.post("/api/documents.info", employee, {
      body: { id: document.id, shareId: data.id },
    });
    expect(shared.status).toBe(200);
    const direct = await server.post("/api/documents.info", employee, {
      body: { id: document.id },
    });
    expect(direct.status).toBe(403);
    const foreign = await buildUser();
    expect(
      (
        await server.post("/api/shares.info", foreign, {
          body: { id: data.id },
        })
      ).status
    ).not.toBe(200);
    const guest = await buildUser({
      teamId: employee.teamId,
      role: UserRole.Guest,
    });
    expect(
      (await server.post("/api/shares.info", guest, { body: { id: data.id } }))
        .status
    ).not.toBe(200);
  });
  it("关闭、撤销和创建者停用会停止服务端读取", async () => {
    const { owner, employee, document } = await fixture();
    const created = await server.post("/api/shares.create", owner, {
      body: { documentId: document.id, enabled: true },
    });
    const { data } = await created.json();
    expect(
      (
        await server.post("/api/shares.update", owner, {
          body: { id: data.id, enabled: false },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await server.post("/api/shares.info", employee, {
          body: { id: data.id },
        })
      ).status
    ).toBe(404);
    await server.post("/api/shares.update", owner, {
      body: { id: data.id, enabled: true },
    });
    await owner.update({ suspendedAt: new Date() });
    expect(
      (
        await server.post("/api/shares.info", employee, {
          body: { id: data.id },
        })
      ).status
    ).not.toBe(200);
  });
  it("拒绝整个个人区域、监管管理员代分享、匿名发布和带下级越界", async () => {
    const { owner, admin, document, personal, team } = await fixture();
    expect(
      (
        await server.post("/api/shares.create", owner, {
          body: { collectionId: personal.id, enabled: true },
        })
      ).status
    ).not.toBe(200);
    expect(
      (
        await server.post("/api/shares.create", admin, {
          body: { documentId: document.id, enabled: true },
        })
      ).status
    ).not.toBe(200);
    expect(
      (
        await server.post("/api/shares.create", owner, {
          body: { documentId: document.id, published: true },
        })
      ).status
    ).toBe(400);
    const child = await buildDocument({
      userId: owner.id,
      teamId: team.id,
      collectionId: personal.id,
      parentDocumentId: document.id,
    });
    const created = await server.post("/api/shares.create", owner, {
      body: {
        documentId: document.id,
        enabled: true,
        includeChildDocuments: true,
      },
    });
    const { data } = await created.json();
    expect(data.includeChildDocuments).toBe(false);
    expect(
      (
        await server.post("/api/documents.info", owner, {
          body: { id: child.id, shareId: data.id },
        })
      ).status
    ).not.toBe(200);
  });
  it("集合Viewer管理员可分享，普通公共读者不能转授权", async () => {
    const { owner, employee, team } = await fixture();
    const collection = await buildCollection({
      userId: employee.id,
      teamId: team.id,
      sharing: true,
    });
    await UserMembership.create({
      collectionId: collection.id,
      userId: owner.id,
      permission: CollectionPermission.Admin,
      createdById: employee.id,
    });
    expect(
      (
        await server.post("/api/shares.create", owner, {
          body: { collectionId: collection.id, enabled: true },
        })
      ).status
    ).toBe(200);
    const ordinaryReader = await buildUser({ teamId: team.id });
    expect(
      (
        await server.post("/api/shares.create", ordinaryReader, {
          body: { collectionId: collection.id, enabled: true },
        })
      ).status
    ).not.toBe(200);
  });
});
