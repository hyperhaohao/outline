import { DocumentIcon } from "outline-icons";
import styled from "styled-components";
import Icon from "@shared/components/Icon";

interface Props {
  icon?: string | null;
  color?: string | null;
  initial: string;
  isDraft?: boolean;
}

/**
 * 所有导航层级共用文章图标；优先保留自定义设置，否则显示默认文档图标。
 *
 * @param props 可读文章的最小图标显示属性。
 * @returns 不包含权限与操作入口的图标。
 */
export function NavigationDocumentIcon({
  icon,
  color,
  initial,
  isDraft,
}: Props) {
  return (
    <IconSlot
      data-navigation-document-icon={icon ? "custom" : "default"}
      aria-hidden
    >
      {icon ? (
        <Icon value={icon} color={color ?? undefined} initial={initial} />
      ) : (
        <DocumentIcon outline={isDraft} />
      )}
    </IconSlot>
  );
}

const IconSlot = styled.span`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
`;
