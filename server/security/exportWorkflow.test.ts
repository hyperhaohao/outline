// @vitest-isolate true
import { Readable } from "node:stream";
import {
  FileOperationFormat,
  FileOperationState,
  UserRole,
} from "@shared/types";
import {
  Event,
  ExportApproval,
  ExportApprovalHistory,
  FileOperation,
} from "@server/models";
import FileStorage from "@server/storage/files";
import ExportDOCXTask from "@server/queues/tasks/ExportDOCXTask";
import {
  buildAdmin,
  buildCollection,
  buildDocument,
  buildAttachment,
  buildPersonalCollection,
  buildTeam,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

vi.mock("@server/storage/files", () => ({
  default: { getFileStream: vi.fn(), getSignedUrl: vi.fn() },
}));
const server = getTestServer();

/** Synthetic resources exercise real permission and transaction boundaries. */
async function fixture() {
  const team = await buildTeam();
  const admin = await buildAdmin({ teamId: team.id });
  const viewer = await buildUser({ teamId: team.id, role: UserRole.Viewer });
  const collection = await buildCollection({
    teamId: team.id,
    userId: admin.id,
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: admin.id,
    collectionId: collection.id,
  });
  return { team, admin, viewer, collection, document };
}

describe("Word export and queryable audit workflow", () => {
  it("supervisory read access cannot export a copied personal attachment", async () => {
    const { admin } = await fixture();
    const owner = await buildUser({ teamId: admin.teamId });
    const personal = await buildPersonalCollection(owner);
    const source = await buildDocument({
      teamId: admin.teamId,
      userId: owner.id,
      collectionId: personal.id,
    });
    const attachment = await buildAttachment({
      teamId: admin.teamId,
      userId: owner.id,
      documentId: source.id,
    });
    const copied = await buildDocument({
      teamId: admin.teamId,
      userId: admin.id,
      text: `![copied](${attachment.redirectUrl})`,
    });
    const response = await server.post("/api/documents.export", admin, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: copied.id, includeChildDocuments: false },
    });
    const body = await response.json();
    const operation = await FileOperation.findByPk(body.data.fileOperation.id, {
      rejectOnEmpty: true,
    });
    const endpoint = process.env.DOCX_CONVERTER_URL;
    const token = process.env.DOCX_CONVERTER_TOKEN;
    process.env.DOCX_CONVERTER_URL = "http://converter.invalid";
    process.env.DOCX_CONVERTER_TOKEN = "synthetic-test";
    try {
      await expect(
        new ExportDOCXTask().loadDataAndExport(operation, admin)
      ).rejects.toMatchObject({ status: 403 });
    } finally {
      if (endpoint === undefined) {
        delete process.env.DOCX_CONVERTER_URL;
      } else {
        process.env.DOCX_CONVERTER_URL = endpoint;
      }
      if (token === undefined) {
        delete process.env.DOCX_CONVERTER_TOKEN;
      } else {
        process.env.DOCX_CONVERTER_TOKEN = token;
      }
    }
  });

  it("audit storage failure blocks administrator export before task creation", async () => {
    const { admin, document } = await fixture();
    const failure = vi
      .spyOn(Event, "create")
      .mockRejectedValueOnce(new Error("Synthetic audit storage failure"));
    const response = await server.post("/api/documents.export", admin, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: document.id, includeChildDocuments: false },
    });
    failure.mockRestore();
    expect(response.status).toBe(503);
    expect(await FileOperation.count({ where: { teamId: admin.teamId } })).toBe(
      0
    );
  });

  it("administrator Word export creates a single-document task and queryable metadata", async () => {
    const { admin, document } = await fixture();
    const response = await server.post("/api/documents.export", admin, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: document.id, includeChildDocuments: false },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    const operation = await FileOperation.findByPk(body.data.fileOperation.id, {
      rejectOnEmpty: true,
    });
    expect(operation.format).toBe(FileOperationFormat.DOCX);
    expect(operation.key).toMatch(/\.docx$/);
    expect(operation.options?.exportedDocumentIds).toEqual([document.id]);
    expect(operation.options?.documentVersions?.[0].revision).toBe(
      document.revisionCount
    );
    const audit = await server.post("/api/securityAudit.list", admin, {
      body: {
        fileOperationId: operation.id,
        authorizationMode: "admin_direct",
      },
    });
    const result = await audit.json();
    expect(result.pagination.total).toBeGreaterThan(0);
    expect(result.data[0].format).toBe("docx");
    expect(result.data[0].actorName).toBe(admin.name);
  });

  it("Word cannot export a collection or children, and requires approval for viewers", async () => {
    const { admin, viewer, collection, document } = await fixture();
    for (const body of [
      {
        resourceId: collection.id,
        resourceType: "collection",
        includeChildDocuments: false,
      },
      {
        resourceId: document.id,
        resourceType: "document",
        includeChildDocuments: true,
      },
    ]) {
      const response = await server.post(
        "/api/exportApprovals.create",
        viewer,
        {
          body: {
            ...body,
            action: "export",
            format: "docx",
            reason: "Synthetic QA",
          },
        }
      );
      expect(response.status).toBe(400);
    }
    const direct = await server.post("/api/documents.export", viewer, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: document.id },
    });
    expect(direct.status).toBe(403);
    const nested = await server.post("/api/documents.export", admin, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: document.id, includeChildDocuments: true },
    });
    expect(nested.status).toBe(400);
  });

  it("approval business history rolls back with a failed transaction", async () => {
    const { admin, viewer, document } = await fixture();
    const request = await server.post("/api/exportApprovals.create", viewer, {
      body: {
        resourceId: document.id,
        resourceType: "document",
        action: "export",
        format: "docx",
        reason: "Synthetic QA",
      },
    });
    expect(request.status).toBe(200);
    const { data } = await request.json();
    expect(
      await ExportApprovalHistory.count({ where: { approvalId: data.id } })
    ).toBe(1);
    const failure = vi
      .spyOn(ExportApprovalHistory, "create")
      .mockRejectedValueOnce(new Error("Synthetic history storage failure"));
    const failed = await server.post("/api/exportApprovals.approve", admin, {
      body: { id: data.id },
    });
    expect(failed.status).toBe(500);
    failure.mockRestore();
    expect((await ExportApproval.findByPk(data.id))?.status).toBe("pending");
    expect(
      await ExportApprovalHistory.count({ where: { approvalId: data.id } })
    ).toBe(1);
    const approved = await server.post("/api/exportApprovals.approve", admin, {
      body: { id: data.id, response: "Synthetic approval" },
    });
    expect(approved.status).toBe(200);
    const detail = await server.post("/api/exportApprovals.info", viewer, {
      body: { id: data.id },
    });
    const info = await detail.json();
    expect(info.data.history).toHaveLength(2);
    expect(info.data.history[1].previousStatus).toBe("pending");
    expect(info.data.history[1].status).toBe("approved");
    const executed = await server.post("/api/exportApprovals.execute", viewer, {
      body: { id: data.id },
    });
    expect(executed.status).toBe(200);
    const execution = await executed.json();
    const history = await ExportApprovalHistory.findOne({
      where: { approvalId: data.id, action: "execute" },
      rejectOnEmpty: true,
    });
    expect(history.previousStatus).toBe("approved");
    expect(history.status).toBe("consumed");
    expect(history.fileOperationId).toBe(execution.data.fileOperationId);
    expect(history.response).toBeNull();
  });

  it("administrators download and resume through authenticated streams, with transfer events", async () => {
    const { admin, document } = await fixture();
    const response = await server.post("/api/documents.export", admin, {
      headers: {
        accept:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      body: { id: document.id, includeChildDocuments: false },
    });
    const { data } = await response.json();
    const operation = await FileOperation.findByPk(data.fileOperation.id, {
      rejectOnEmpty: true,
    });
    await operation.update({ state: FileOperationState.Complete, size: 10 });
    vi.mocked(FileStorage.getFileStream).mockImplementation(
      async (_key, range) =>
        Readable.from([
          Buffer.from("0123456789").subarray(
            range?.start ?? 0,
            (range?.end ?? 9) + 1
          ),
        ])
    );
    for (const range of [undefined, "bytes=3-5", undefined]) {
      const download = await server.post(
        "/api/fileOperations.redirect",
        admin,
        { body: { id: operation.id }, ...(range ? { headers: { range } } : {}) }
      );
      expect(download.status).toBe(range ? 206 : 200);
      expect(download.headers.get("location")).toBeNull();
      expect(download.headers.get("content-type")).toContain(
        "wordprocessingml.document"
      );
      expect(await download.text()).toBe(range ? "345" : "0123456789");
    }
    expect(FileStorage.getSignedUrl).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      const events = await Event.findAll({
        where: {
          teamId: admin.teamId,
          name: "security.audit",
          "data.fileOperationId": operation.id,
          "data.operation": "export.download",
          "data.result": "complete",
        },
      });
      expect(events).toHaveLength(3);
      expect(new Set(events.map((event) => event.data?.transferId)).size).toBe(
        3
      );
    });
    const audit = await server.post("/api/securityAudit.list", admin, {
      body: { fileOperationId: operation.id },
    });
    expect(audit.status).toBe(200);
    const entries = (await audit.json()).data;
    const starts = entries.filter(
      (entry: { operation: string; result: string }) =>
        entry.operation === "export.download" && entry.result === "allowed"
    );
    expect(starts).toHaveLength(3);
    expect(
      starts.every(
        (entry: { transferConfirmed: boolean }) => entry.transferConfirmed
      )
    ).toBe(true);
  });

  it("ordinary users cannot inspect audit metadata or another applicant's history", async () => {
    const { admin, viewer, document } = await fixture();
    const response = await server.post("/api/securityAudit.list", viewer, {
      body: {},
    });
    expect(response.status).toBe(403);
    const other = await buildUser({ teamId: admin.teamId });
    const request = await server.post("/api/exportApprovals.create", viewer, {
      body: {
        resourceId: document.id,
        resourceType: "document",
        action: "export",
        format: "docx",
        reason: "Synthetic QA",
      },
    });
    const { data } = await request.json();
    expect(
      (
        await server.post("/api/exportApprovals.info", other, {
          body: { id: data.id },
        })
      ).status
    ).toBe(403);
  });
});
