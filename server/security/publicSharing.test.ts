import { CollectionPermission, UserRole } from "@shared/types";
import { Collection, Share, UserMembership } from "@server/models";
import {
  buildTeam,
  buildAdmin,
  buildUser,
  buildCollection,
  buildDocument,
  buildPersonalCollection,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";
import { Readable } from "node:stream";
import FileStorage from "@server/storage/files";
import { buildAttachment } from "@server/test/factories";
import { parser } from "@server/editor";
import * as audit from "@server/security/audit";

const server = getTestServer();
async function fixture() {
  const team = await buildTeam({ sharing: true });
  const admin = await buildAdmin({ teamId: team.id });
  const employee = await buildUser({ teamId: team.id, role: UserRole.Viewer });
  const collection = await buildCollection({
    teamId: team.id,
    userId: admin.id,
    permission: null,
    sharing: true,
  });
  const root = await buildDocument({
    teamId: team.id,
    userId: admin.id,
    collectionId: collection.id,
    title: "Public root",
  });
  const child = await buildDocument({
    teamId: team.id,
    userId: admin.id,
    collectionId: collection.id,
    parentDocumentId: root.id,
    title: "Public child",
  });
  const grandchild = await buildDocument({
    teamId: team.id,
    userId: admin.id,
    collectionId: collection.id,
    parentDocumentId: child.id,
    title: "Public grandchild",
  });
  const outside = await buildDocument({
    teamId: team.id,
    userId: admin.id,
    collectionId: collection.id,
  });
  const structure = await Collection.findByPk(collection.id, {
    includeDocumentStructure: true,
    rejectOnEmpty: true,
  });
  for (const document of [root, child, grandchild, outside]) {
    await structure.addDocumentToStructure(document);
  }
  return {
    team,
    admin,
    employee,
    collection,
    root,
    child,
    grandchild,
    outside,
  };
}

describe("Explicit administrator public shares and ordinary internal URLs", () => {
  it("rejects employee publication and legacy grant creation, without increasing resource permissions", async () => {
    const { admin, employee, collection, root } = await fixture();
    await UserMembership.create({
      userId: employee.id,
      collectionId: collection.id,
      permission: CollectionPermission.Admin,
      createdById: admin.id,
    });
    for (const audience of ["public", "workspace"]) {
      const response = await server.post("/api/shares.create", employee, {
        body: { documentId: root.id, published: true, audience, enabled: true },
      });
      expect(response.status).toBe(403);
    }
    const response = await server.post("/api/shares.create", admin, {
      body: { documentId: root.id, audience: "workspace", enabled: true },
    });
    expect(response.status).toBe(403);
  });

  it("publishes a parent once, serves anonymous descendants, rejects siblings, and revokes the whole subtree", async () => {
    const { admin, root, child, grandchild, outside } = await fixture();
    const response = await server.post("/api/shares.create", admin, {
      body: { documentId: root.id, published: true },
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.audience).toBe("public");
    expect(data.includeChildDocuments).toBe(true);
    const share = await Share.findByPk(data.id, { rejectOnEmpty: true });
    expect(share.publicAccessVersion).toBe(1);
    expect(share.internalEnabled).toBe(false);
    for (const document of [root, child, grandchild]) {
      const documentResponse = await server.post("/api/documents.info", {
        body: { id: document.id, shareId: share.id },
      });
      expect(documentResponse.status).toBe(200);
    }
    expect(
      (
        await server.post("/api/documents.info", {
          body: { id: outside.id, shareId: share.id },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await server.post("/api/shares.revoke", admin, {
          body: { id: share.id },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await server.post("/api/documents.info", {
          body: { id: child.id, shareId: share.id },
        })
      ).status
    ).toBe(404);
  });

  it("does not reactivate historical public records or convert an internal share into public", async () => {
    const { team, admin, root } = await fixture();
    const legacy = await Share.create({
      teamId: team.id,
      userId: admin.id,
      documentId: root.id,
      audience: "public",
      published: true,
    });
    expect(
      (await server.post("/api/shares.info", { body: { id: legacy.id } }))
        .status
    ).toBe(404);
    const internal = await Share.create({
      teamId: team.id,
      userId: admin.id,
      documentId: root.id,
      audience: "workspace",
      internalEnabled: true,
      published: false,
    });
    expect(
      (
        await server.post("/api/shares.update", admin, {
          body: { id: internal.id, published: true },
        })
      ).status
    ).toBe(400);
    const response = await server.post("/api/shares.create", admin, {
      body: { documentId: root.id, published: true },
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.id).not.toBe(legacy.id);
    expect(data.id).not.toBe(internal.id);
  });

  it("an old internal link cannot grant an employee access to a private document", async () => {
    const { team, admin, employee, collection, root } = await fixture();
    const internal = await Share.create({
      teamId: team.id,
      userId: admin.id,
      documentId: root.id,
      audience: "workspace",
      internalEnabled: true,
      published: false,
    });
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: root.id, shareId: internal.id },
        })
      ).status
    ).toBe(403);
    await UserMembership.create({
      userId: employee.id,
      collectionId: collection.id,
      permission: CollectionPermission.Read,
      createdById: admin.id,
    });
    expect(
      (
        await server.post("/api/documents.info", employee, {
          body: { id: root.id, shareId: internal.id },
        })
      ).status
    ).toBe(200);
  });

  it("filters drafts and moved descendants and supports a single-document scope", async () => {
    const { admin, team, root, child, grandchild } = await fixture();
    const response = await server.post("/api/shares.create", admin, {
      body: {
        documentId: root.id,
        published: true,
        includeChildDocuments: false,
      },
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(
      (
        await server.post("/api/documents.info", {
          body: { id: child.id, shareId: data.id },
        })
      ).status
    ).toBe(403);
    await server.post("/api/shares.update", admin, {
      body: { id: data.id, includeChildDocuments: true },
    });
    await grandchild.update({ publishedAt: null });
    const moved = await buildCollection({ teamId: team.id, userId: admin.id });
    await child.update({ collectionId: moved.id });
    expect(
      (
        await server.post("/api/documents.info", {
          body: { id: child.id, shareId: data.id },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await server.post("/api/documents.info", {
          body: { id: grandchild.id, shareId: data.id },
        })
      ).status
    ).not.toBe(200);
  });

  it("rejects publication of another person's personal document and a whole personal collection", async () => {
    const { team, admin } = await fixture();
    const owner = await buildUser({ teamId: team.id });
    const personal = await buildPersonalCollection(owner);
    const document = await buildDocument({
      teamId: team.id,
      userId: owner.id,
      collectionId: personal.id,
    });
    expect(
      (
        await server.post("/api/shares.create", admin, {
          body: { documentId: document.id, published: true },
        })
      ).status
    ).not.toBe(200);
    const own = await buildPersonalCollection(admin);
    expect(
      (
        await server.post("/api/shares.create", admin, {
          body: { collectionId: own.id, published: true },
        })
      ).status
    ).not.toBe(200);
  });

  it("streams only referenced images and does not expose copied personal images or raw files", async () => {
    const { team, admin, root } = await fixture();
    const image = await buildAttachment({
      teamId: team.id,
      userId: admin.id,
      documentId: root.id,
      contentType: "image/png",
    });
    const pdf = await buildAttachment({
      teamId: team.id,
      userId: admin.id,
      documentId: root.id,
      contentType: "application/pdf",
    });
    const owner = await buildUser({ teamId: team.id });
    const personal = await buildPersonalCollection(owner);
    const source = await buildDocument({
      teamId: team.id,
      userId: owner.id,
      collectionId: personal.id,
    });
    const copied = await buildAttachment({
      teamId: team.id,
      userId: owner.id,
      documentId: source.id,
      contentType: "image/png",
    });
    const text = `![own](${image.redirectUrl})\n\n[pdf](${pdf.redirectUrl})\n\n![copied](${copied.redirectUrl})`;
    await root.update({ text, content: parser.parse(text).toJSON() });
    const created = await server.post("/api/shares.create", admin, {
      body: { documentId: root.id, published: true },
    });
    expect(created.status).toBe(200);
    const { data } = await created.json();
    const stream = vi
      .spyOn(FileStorage, "getFileStream")
      .mockImplementation(async () => Readable.from(["synthetic-image"]));
    try {
      const imageResponse = await server.fetch(
        `/api/shares.attachment?id=${image.id}&shareId=${data.id}&documentId=${root.id}`
      );
      expect(imageResponse.status).toBe(200);
      expect(imageResponse.headers.get("location")).toBeNull();
      expect(await imageResponse.text()).toBe("synthetic-image");
      expect(
        (
          await server.fetch(
            `/api/shares.attachment?id=${pdf.id}&shareId=${data.id}&documentId=${root.id}`
          )
        ).status
      ).toBe(403);
      expect(
        (
          await server.fetch(
            `/api/shares.attachment?id=${copied.id}&shareId=${data.id}&documentId=${root.id}`
          )
        ).status
      ).toBe(404);
      expect(stream).toHaveBeenCalledTimes(1);
    } finally {
      stream.mockRestore();
    }
  });

  it("expiry and loss of the publisher's administrator role invalidate public access", async () => {
    const { admin, root } = await fixture();
    const response = await server.post("/api/shares.create", admin, {
      body: { documentId: root.id, published: true },
    });
    const { data } = await response.json();
    const share = await Share.findByPk(data.id, { rejectOnEmpty: true });
    await share.update({ expiresAt: new Date(Date.now() - 1000) });
    expect(
      (await server.post("/api/shares.info", { body: { id: data.id } })).status
    ).toBe(404);
    await share.update({ expiresAt: null });
    await admin.update({ role: UserRole.Viewer });
    expect(
      (await server.post("/api/shares.info", { body: { id: data.id } })).status
    ).toBe(404);
  });

  it("does not commit a public grant when the required audit write fails", async () => {
    const { admin, root } = await fixture();
    const failure = vi
      .spyOn(audit, "recordAudit")
      .mockRejectedValueOnce(new Error("Synthetic audit failure"));
    try {
      expect(
        (
          await server.post("/api/shares.create", admin, {
            body: { documentId: root.id, published: true },
          })
        ).status
      ).toBe(500);
    } finally {
      failure.mockRestore();
    }
    expect(
      await Share.count({
        where: {
          documentId: root.id,
          audience: "public",
          publicAccessVersion: 1,
        },
      })
    ).toBe(0);
  });
});
