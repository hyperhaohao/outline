import { action, makeObservable, observable, runInAction } from "mobx";
import type {
  AuthorizedNavigationCollection,
  AuthorizedNavigationNode,
  AuthorizedNavigationResult,
} from "@shared/types/AuthorizedNavigation";
import { client } from "~/utils/ApiClient";
import type RootStore from "./RootStore";

/** 当前身份专属的导航状态，不持久化目录标题或完整Collection对象。 */
export default class AuthorizedNavigationStore {
  @observable enabled = false;
  @observable.shallow groups: AuthorizedNavigationCollection[] = [];
  @observable expanded = new Set<string>();
  @observable loading = new Set<string>();
  @observable errors = new Set<string>();
  private generation = 0;
  private identity = "";
  private refreshing = false;

  /** 初始化非持久化导航状态。 */
  constructor(private rootStore: RootStore) {
    makeObservable(this);
  }

  /** 登出或切换身份时立即清空，并使旧响应失效。 */
  @action clear() {
    this.generation++;
    this.identity = "";
    this.groups = [];
    this.enabled = false;
    this.expanded.clear();
    this.loading.clear();
    this.errors.clear();
    this.refreshing = false;
  }

  /** 按当前会话重新获取分组，过期响应不能覆盖新身份的数据。 */
  refresh = async () => {
    const user = this.rootStore.auth.user;
    if (!user || this.refreshing) {
      return;
    }
    const identity = `${this.rootStore.auth.currentTeamId}:${user.id}`;
    if (identity !== this.identity) {
      this.clear();
      this.identity = identity;
      this.restoreExpansion();
    }
    this.refreshing = true;
    const generation = ++this.generation;
    try {
      const response = await client.post<{ data: AuthorizedNavigationResult }>(
        "/navigation.collections"
      );
      if (
        generation !== this.generation ||
        identity !== this.identity ||
        identity !==
          `${this.rootStore.auth.currentTeamId}:${this.rootStore.auth.user?.id}`
      ) {
        return;
      }
      const loadedIds = new Set(
        this.groups.filter((group) => group.documents).map((group) => group.id)
      );
      runInAction(() => {
        this.enabled = response.data.enabled;
        this.groups = response.data.collections.map((group) => {
          const previous = this.groups.find((item) => item.id === group.id);
          if (!previous?.documents) {
            return group;
          }
          const readable = new Set(group.documentIds);
          const prune = (
            nodes: AuthorizedNavigationNode[]
          ): AuthorizedNavigationNode[] =>
            nodes.flatMap((node) => {
              const children = prune(node.children);
              return readable.has(node.id) ? [{ ...node, children }] : children;
            });
          const next = { ...group, documents: prune(previous.documents) };
          return JSON.stringify(previous) === JSON.stringify(next)
            ? previous
            : next;
        });
        this.loading.clear();
        this.errors.clear();
      });
      // 已加载目录在后台更新，保留当前树及展开状态；撤权节点已在上面移除。
      await Promise.all(
        this.groups
          .filter((group) => loadedIds.has(group.id))
          .map((group) => this.loadGroup(group.id))
      );
    } catch {
      if (generation === this.generation) {
        runInAction(() => {
          this.groups = [];
          this.enabled = false;
        });
      }
    } finally {
      if (generation === this.generation) {
        this.refreshing = false;
      }
    }
  };

  /** 仅加载当前有权的集合分组；撤权时丢弃旧树。 */
  loadGroup = async (id: string) => {
    if (this.loading.has(id)) {
      return;
    }
    const generation = this.generation;
    runInAction(() => {
      this.loading.add(id);
      this.errors.delete(id);
    });
    try {
      const response = await client.post<{ data: AuthorizedNavigationResult }>(
        "/navigation.collections",
        { collectionId: id }
      );
      if (generation !== this.generation) {
        return;
      }
      runInAction(() => {
        const replacement = response.data.collections.find(
          (group) => group.id === id
        );
        this.groups = this.groups.flatMap((group) =>
          group.id === id
            ? replacement
              ? [
                  JSON.stringify(group) === JSON.stringify(replacement)
                    ? group
                    : replacement,
                ]
              : []
            : [group]
        );
      });
    } catch {
      if (generation === this.generation) {
        runInAction(() => {
          this.groups = this.groups.map((group) =>
            group.id === id ? { ...group, documents: undefined } : group
          );
          this.errors.add(id);
        });
      }
    } finally {
      if (generation === this.generation) {
        runInAction(() => this.loading.delete(id));
      }
    }
  };

  /** 判断文档是否已经由普通集合或部分授权集合承接。 */
  isRepresented = (documentId: string) => {
    if (!this.enabled) {
      return false;
    }
    if (this.groups.some((group) => group.documentIds.includes(documentId))) {
      return true;
    }
    const doc = this.rootStore.documents.get(documentId);
    const collection = doc?.collectionId
      ? this.rootStore.collections.get(doc.collectionId)
      : undefined;
    return (
      !!collection &&
      !collection.isPersonal &&
      !!this.rootStore.policies.abilities(collection.id).readDocument
    );
  };

  /** 展开或折叠导航节点，持久化内容仅为当前身份的节点ID。 */
  @action toggle(id: string) {
    if (this.expanded.has(id)) {
      this.expanded.delete(id);
    } else {
      this.expanded.add(id);
    }
    this.persistExpansion();
  }

  /** 为当前打开文章展开其导航路径。 */
  @action expand(ids: string[]) {
    ids.forEach((id) => this.expanded.add(id));
    this.persistExpansion();
  }

  /** 恢复当前员工自己的展开状态，存储不可用时保持内存状态。 */
  private restoreExpansion() {
    try {
      const ids: string[] = JSON.parse(
        localStorage.getItem(`rmwiki-navigation:${this.identity}`) ?? "[]"
      );
      if (Array.isArray(ids)) {
        runInAction(() => {
          this.expanded = new Set(ids.filter((id) => typeof id === "string"));
        });
      }
    } catch {
      runInAction(() => this.expanded.clear());
    }
  }

  /** 只保存展开ID，不保存标题、正文或会话信息。 */
  private persistExpansion() {
    try {
      localStorage.setItem(
        `rmwiki-navigation:${this.identity}`,
        JSON.stringify([...this.expanded])
      );
    } catch {
      // 浏览器禁用存储时继续使用当前内存状态。
      return;
    }
  }
}
