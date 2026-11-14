import { runInAction } from "mobx";
import { vi } from "vitest";
import type {
  AuthorizedNavigationResult,
  AuthorizedNavigationCollection,
} from "@shared/types/AuthorizedNavigation";
import stores from "~/stores";
import { client } from "~/utils/ApiClient";

const group: AuthorizedNavigationCollection = {
  id: "collection-a",
  name: "部门目录",
  navigationOnly: true,
  index: "a",
  documentIds: ["readable"],
};

/** 构造可控的异步响应，验证身份切换与撤权时的并发边界。 */
function deferred() {
  let resolve: (value: { data: AuthorizedNavigationResult }) => void = () => {};
  const promise = new Promise<{ data: AuthorizedNavigationResult }>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  stores.clear();
  stores.users.add({ id: "viewer-a", name: "Viewer A" });
  stores.users.add({ id: "viewer-b", name: "Viewer B" });
  runInAction(() => {
    stores.auth.currentTeamId = "team-a";
    stores.auth.currentUserId = "viewer-a";
  });
});

it("丢弃登出前尚未返回的目录响应", async () => {
  const pending = deferred();
  vi.mocked(client.post).mockReturnValueOnce(pending.promise);
  const request = stores.navigation.refresh();
  stores.navigation.clear();
  runInAction(() => {
    stores.auth.currentUserId = "viewer-b";
  });
  pending.resolve({ data: { enabled: true, collections: [group] } });
  await request;
  expect(stores.navigation.groups).toEqual([]);
  expect(stores.navigation.enabled).toBe(false);
});

it("即使没有显式clear，旧账号响应也不能覆盖当前账号", async () => {
  const pending = deferred();
  vi.mocked(client.post).mockReturnValueOnce(pending.promise);
  const request = stores.navigation.refresh();
  runInAction(() => {
    stores.auth.currentUserId = "viewer-b";
  });
  pending.resolve({ data: { enabled: true, collections: [group] } });
  await request;
  expect(stores.navigation.groups).toEqual([]);
});

it("撤权后的旧分组请求不能复活已移除的节点", async () => {
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [group] },
  });
  await stores.navigation.refresh();
  const pending = deferred();
  vi.mocked(client.post).mockReturnValueOnce(pending.promise);
  const request = stores.navigation.loadGroup(group.id);
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [] },
  });
  await stores.navigation.refresh();
  pending.resolve({
    data: {
      enabled: true,
      collections: [
        {
          ...group,
          documents: [
            {
              id: "readable",
              title: "已撤权标题",
              url: "/doc/readable",
              children: [],
            },
          ],
        },
      ],
    },
  });
  await request;
  expect(stores.navigation.groups).toEqual([]);
});

it("获取目录失败时移除旧数据并回到原共享入口", async () => {
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [group] },
  });
  await stores.navigation.refresh();
  vi.mocked(client.post).mockRejectedValueOnce(
    new Error("network unavailable")
  );
  await stores.navigation.refresh();
  expect(stores.navigation.groups).toEqual([]);
  expect(stores.navigation.enabled).toBe(false);
});

it("集合基础信息不被当成完整集合阅读权", () => {
  stores.collections.add({ id: "collection-a", name: "基础信息" });
  stores.documents.add({
    id: "doc-a",
    title: "文章",
    collectionId: "collection-a",
  });
  runInAction(() => {
    stores.navigation.enabled = true;
  });
  expect(stores.navigation.isRepresented("doc-a")).toBe(false);
  stores.policies.add({
    id: "collection-a",
    abilities: { readDocument: true },
  });
  expect(stores.navigation.isRepresented("doc-a")).toBe(true);
});

it("只预取明确可读的文档关系，不猜测集合或父文档访问权", async () => {
  const doc = stores.documents.add({
    id: "doc-a",
    title: "授权子文档",
    collectionId: "collection-a",
    parentDocumentId: "parent-a",
  });
  stores.policies.add({ id: doc.id, abilities: { read: true } });
  await doc.loadRelations();
  expect(client.post).not.toHaveBeenCalled();
});

it("完整集合阅读者保留原集合和父文档预取", async () => {
  const collection = stores.collections.add({
    id: "collection-full",
    name: "完整集合",
  });
  const parent = stores.documents.add({ id: "parent-full", title: "父文档" });
  const doc = stores.documents.add({
    id: "child-full",
    title: "子文档",
    collectionId: collection.id,
    parentDocumentId: parent.id,
  });
  stores.policies.add({ id: collection.id, abilities: { readDocument: true } });
  stores.policies.add({ id: doc.id, abilities: { read: true } });
  const fetchCollection = vi
    .spyOn(stores.collections, "fetch")
    .mockResolvedValueOnce(collection);
  const fetchParent = vi
    .spyOn(stores.documents, "fetch")
    .mockResolvedValueOnce(parent);
  await doc.loadRelations();
  expect(fetchCollection).toHaveBeenCalledWith(collection.id);
  expect(fetchParent).toHaveBeenCalledWith(parent.id);
  fetchCollection.mockRestore();
  fetchParent.mockRestore();
});

it("周期刷新保留已加载树，响应未变化时保留节点引用", async () => {
  const loaded = {
    ...group,
    documents: [
      { id: "readable", title: "原文章", url: "/doc/readable", children: [] },
    ],
  };
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [loaded] },
  });
  await stores.navigation.refresh();
  const original = stores.navigation.groups[0];
  const pending = deferred();
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [group] },
  });
  vi.mocked(client.post).mockReturnValueOnce(pending.promise);
  const request = stores.navigation.refresh();
  await Promise.resolve();
  expect(stores.navigation.groups[0]).toBe(original);
  expect(stores.navigation.groups[0].documents).toEqual(loaded.documents);
  expect(stores.navigation.loading.has(group.id)).toBe(true);
  pending.resolve({ data: { enabled: true, collections: [loaded] } });
  await request;
  expect(stores.navigation.groups[0]).toBe(original);
  expect(stores.navigation.loading.has(group.id)).toBe(false);
});

it("后台更新完成前移除已撤权父节点，保留有权后代且能更新标题", async () => {
  const loaded = {
    ...group,
    documentIds: ["parent", "readable"],
    documents: [
      {
        id: "parent",
        title: "被撤权父节点",
        url: "/doc/parent",
        children: [
          {
            id: "readable",
            title: "原文章",
            url: "/doc/readable",
            children: [],
          },
        ],
      },
    ],
  };
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [loaded] },
  });
  await stores.navigation.refresh();
  const pending = deferred();
  vi.mocked(client.post).mockResolvedValueOnce({
    data: { enabled: true, collections: [group] },
  });
  vi.mocked(client.post).mockReturnValueOnce(pending.promise);
  const request = stores.navigation.refresh();
  await Promise.resolve();
  expect(stores.navigation.groups[0].documents?.map((node) => node.id)).toEqual(
    ["readable"]
  );
  pending.resolve({
    data: {
      enabled: true,
      collections: [
        {
          ...group,
          documents: [
            {
              id: "readable",
              title: "已改名文章",
              url: "/doc/readable",
              children: [],
            },
          ],
        },
      ],
    },
  });
  await request;
  expect(stores.navigation.groups[0].documents?.[0].title).toBe("已改名文章");
});
