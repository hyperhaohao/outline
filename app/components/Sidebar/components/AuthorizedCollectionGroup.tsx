import styled from "styled-components";
import { breakpoint } from "@shared/styles/breakpoint";
import { CollectionDisplayIcon } from "~/components/Icons/CollectionIcon";
import { s } from "@shared/styles";
import { observer } from "mobx-react";
import { useEffect, useRef } from "react";
import { CollapsedIcon } from "outline-icons";
import { NavigationDocumentIcon } from "~/components/Icons/NavigationDocumentIcon";
import type {
  AuthorizedNavigationCollection,
  AuthorizedNavigationNode,
} from "@shared/types/AuthorizedNavigation";
import useStores from "~/hooks/useStores";
import SidebarLink from "./SidebarLink";
import NavLink from "./NavLink";

/** 仅作导航的集合分组，不加载完整Collection，也不提供集合操作。 */
export const AuthorizedCollectionGroup = observer(
  function AuthorizedCollectionGroup({
    group,
  }: {
    group: AuthorizedNavigationCollection;
  }) {
    const { navigation, ui } = useStores();
    const expanded = navigation.expanded.has(group.id);
    const openedFor = useRef<string | undefined>(undefined);
    const pathOpenedFor = useRef<string | undefined>(undefined);
    const loading = navigation.loading.has(group.id);
    const error = navigation.errors.has(group.id);

    useEffect(() => {
      if (expanded && !group.documents && !loading && !error) {
        void navigation.loadGroup(group.id);
      }
    }, [expanded, group.id, group.documents, loading, error, navigation]);

    useEffect(() => {
      if (
        !ui.activeDocumentId ||
        !group.documentIds.includes(ui.activeDocumentId)
      ) {
        return;
      }
      const findPath = (
        nodes: AuthorizedNavigationNode[]
      ): string[] | undefined => {
        for (const node of nodes) {
          if (node.id === ui.activeDocumentId) {
            return [];
          }
          const path = findPath(node.children);
          if (path) {
            return [node.id, ...path];
          }
        }
        return undefined;
      };
      if (openedFor.current !== ui.activeDocumentId) {
        navigation.expand([group.id]);
        openedFor.current = ui.activeDocumentId;
      }
      if (group.documents && pathOpenedFor.current !== ui.activeDocumentId) {
        navigation.expand(findPath(group.documents) ?? []);
        pathOpenedFor.current = ui.activeDocumentId;
      }
    }, [
      ui.activeDocumentId,
      group.id,
      group.documentIds,
      group.documents,
      navigation,
    ]);

    return (
      <div
        data-authorized-collection={group.id}
        onPointerDown={(event) => {
          if (event.pointerType !== "touch") {
            event.stopPropagation();
          }
        }}
        onDragStart={(event) => event.preventDefault()}
      >
        <GroupButton
          type="button"
          aria-label={group.name}
          aria-expanded={expanded}
          onClick={() => navigation.toggle(group.id)}
        >
          <GroupCaret $expanded={expanded} size={20} aria-hidden />
          <GroupIcon>
            <CollectionDisplayIcon collection={group} expanded={expanded} />
          </GroupIcon>
          <span>{group.name}</span>
        </GroupButton>
        {expanded && loading && !group.documents && (
          <SidebarLink label="正在加载…" depth={2} disabled />
        )}
        {expanded && error && (
          <SidebarLink
            label="目录加载失败，点击重试"
            depth={2}
            onClick={() => {
              void navigation.loadGroup(group.id);
            }}
          />
        )}
        {expanded &&
          group.documents?.map((node) => (
            <AuthorizedDocumentNode key={node.id} node={node} depth={2} />
          ))}
      </div>
    );
  }
);

/** 渲染服务端过滤后的节点；正文及编辑仍走原文档接口。 */
const AuthorizedDocumentNode = observer(function AuthorizedDocumentNode({
  node,
  depth,
}: {
  node: AuthorizedNavigationNode;
  depth: number;
}) {
  const { navigation, ui } = useStores();
  const expanded = navigation.expanded.has(node.id);
  return (
    <div data-authorized-document={node.id}>
      <NodeRow
        $active={ui.activeDocumentId === node.id}
        style={{ paddingInlineStart: Math.max(depth - 1, 0) * 16 + 8 }}
      >
        {node.children.length ? (
          <NodeToggle
            type="button"
            aria-label={`${expanded ? "收起" : "展开"}${node.title}`}
            aria-expanded={expanded}
            onClick={() => navigation.toggle(node.id)}
          >
            <GroupCaret $expanded={expanded} size={20} aria-hidden />
          </NodeToggle>
        ) : (
          <NodeSpacer />
        )}
        <NodeLink
          to={{ pathname: node.url, state: { sidebarContext: "collections" } }}
          aria-current={ui.activeDocumentId === node.id ? "page" : undefined}
        >
          <NavigationDocumentIcon
            icon={node.icon}
            color={node.color}
            initial={node.title.charAt(0).toUpperCase()}
          />
          <span>{node.title}</span>
        </NodeLink>
      </NodeRow>
      {expanded &&
        node.children.map((child) => (
          <AuthorizedDocumentNode
            key={child.id}
            node={child}
            depth={depth + 1}
          />
        ))}
    </div>
  );
});

// 分组只负责展开，使用稳定按钮，避免通用链接懒挂载菜单更换点击目标。
const GroupButton = styled.button`
  display: flex;
  align-items: center;
  gap: 0;
  width: 100%;
  min-height: 30px;
  padding: 12px 16px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: ${s("sidebarText")};
  font: inherit;
  font-size: 16px;
  font-weight: 475;
  line-height: 24px;
  text-align: start;
  cursor: pointer;
  &:hover {
    background: ${s("sidebarHoverBackground")};
    color: ${s("text")};
  }
  &:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: -2px;
  }
  ${breakpoint("tablet")`padding: 3px 8px 3px 12px; font-size: 14px;`}
  & > span:last-child {
    margin-inline-start: 2px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

const NodeRow = styled.div<{ $active: boolean }>`
  display: flex;
  align-items: center;
  min-height: 30px;
  color: ${(props) => (props.$active ? props.theme.text : props.theme.sidebarText)};
  font-weight: 475;
  border-radius: 4px;
  background: ${(props) => (props.$active ? props.theme.sidebarActiveBackground : "transparent")};
  &:hover {
    background: ${s("sidebarHoverBackground")};
  }
  @media (hover: hover) {
    &:hover {
      color: ${s("text")};
    }
  }
`;
const NodeToggle = styled.button`
  width: 16px;
  flex: 0 0 16px;
  height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
`;
const NodeSpacer = styled.span`
  width: 16px;
  flex: 0 0 16px;
`;
const NodeLink = styled(NavLink)`
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  min-width: 0;
  height: 30px;
  padding-inline-end: 8px;
  color: inherit;
  text-decoration: none;
  & > svg {
    flex-shrink: 0;
  }
  & > span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;

const GroupCaret = styled(CollapsedIcon)<{ $expanded: boolean }>`
  flex: 0 0 20px;
  color: ${s("textSecondary")};
  transform: ${(props) => (props.$expanded ? "none" : "rotate(-90deg)")};
  [dir="rtl"] & {
    transform: ${(props) => (props.$expanded ? "none" : "rotate(90deg)")};
  }
`;
const GroupIcon = styled.span`
  display: flex;
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  margin-inline-start: -4px;
`;
