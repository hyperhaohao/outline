/** 员工侧栏允许展示的文档元信息，不包含正文或无权父节点。 */
export interface AuthorizedNavigationNode {
  id: string;
  title: string;
  url: string;
  icon?: string | null;
  color?: string | null;
  children: AuthorizedNavigationNode[];
}

/** 仅作导航分组的集合，不能作为完整Collection模型使用。 */
export interface AuthorizedNavigationCollection {
  id: string;
  name: string;
  navigationOnly: true;
  icon?: string | null;
  color?: string | null;
  isPrivate?: boolean;
  index: string | null;
  documentIds: string[];
  documents?: AuthorizedNavigationNode[];
}

/** 当前会话的部分授权目录响应。 */
export interface AuthorizedNavigationResult {
  enabled: boolean;
  collections: AuthorizedNavigationCollection[];
}
