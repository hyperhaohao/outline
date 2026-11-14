import { observer } from "mobx-react";
import { CollectionIcon, PrivateCollectionIcon } from "outline-icons";
import styled from "styled-components";
import Icon from "@shared/components/Icon";
import { colorPalette } from "@shared/constants";
import useContrastColor from "@shared/hooks/useContrastColor";
import Avatar from "~/components/Avatar/Avatar";
import type Collection from "~/models/Collection";
import useStores from "~/hooks/useStores";

type Props = {
  /** The collection to show an icon for */
  collection: Collection;
  /** Whether the icon should be the "expanded" graphic when displaying the default collection icon */
  expanded?: boolean;
  /** The size of the icon, 24px is default to match standard icons */
  size?: number;
  /** The color of the icon, defaults to the collection color */
  color?: string;
  className?: string;
};

function ResolvedCollectionIcon({
  collection,
  color: inputColor,
  expanded,
  size,
  className,
}: Props) {
  const { users } = useStores();
  const owner = collection.ownerId ? users.get(collection.ownerId) : undefined;

  // A personal collection always shows the avatar of its owner.
  if (owner) {
    const iconSize = size ?? 24;
    return (
      <AvatarWrapper $size={iconSize} className={className}>
        <Avatar model={owner} size={Math.round((iconSize * 2) / 3)} />
      </AvatarWrapper>
    );
  }

  return (
    <CollectionDisplayIcon
      collection={collection}
      color={inputColor}
      expanded={expanded}
      size={size}
      className={className}
    />
  );
}

/** 集合图标的最小显示元信息，不包含授权或正文。 */
export interface CollectionIconData {
  icon?: string | null;
  color?: string | null;
  isPrivate?: boolean;
  initial?: string;
  name?: string;
}

/** 原生集合及部分授权分组共用相同图标、主题对比色和自定义Emoji渲染。 */
export const CollectionDisplayIcon = observer(function CollectionDisplayIcon({
  collection,
  color: inputColor,
  expanded,
  size,
  className,
}: Omit<Props, "collection"> & { collection: CollectionIconData }) {
  const contrastColor = useContrastColor();
  if (!collection.icon || collection.icon === "collection") {
    const color =
      inputColor || contrastColor(collection.color ?? colorPalette[0]);

    const Component = collection.isPrivate
      ? PrivateCollectionIcon
      : CollectionIcon;
    return (
      <Component
        color={color}
        expanded={expanded}
        size={size}
        className={className}
      />
    );
  }

  return (
    <Icon
      value={collection.icon}
      color={inputColor ?? collection.color ?? undefined}
      size={size}
      initial={
        collection.initial ?? (collection.name?.charAt(0) ?? "?").toUpperCase()
      }
      className={className}
      forceColor={inputColor ? true : false}
    />
  );
});

const AvatarWrapper = styled.span<{ $size: number }>`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: ${(props) => props.$size}px;
  height: ${(props) => props.$size}px;
`;

export default observer(ResolvedCollectionIcon);
