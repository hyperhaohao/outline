import copy from "copy-to-clipboard";
import { observer } from "mobx-react";
import { useEffect, useState } from "react";
import type { Ref } from "react";
import styled from "styled-components";
import { toast } from "sonner";
import { dingtalkLink } from "@shared/utils/dingtalkLink";
import Document from "~/models/Document";
import type Collection from "~/models/Collection";
import type Share from "~/models/Share";
import Button from "~/components/Button";
import Switch from "~/components/Switch";
import Text from "~/components/Text";
import useCurrentUser from "~/hooks/useCurrentUser";
import useCurrentTeam from "~/hooks/useCurrentTeam";
import usePolicy from "~/hooks/usePolicy";
import useStores from "~/hooks/useStores";
import { client } from "~/utils/ApiClient";
import { urlify } from "~/utils/routeHelpers";
import { errToString } from "@shared/utils/error";

interface Props {
  resource: Document | Collection;
  share?: Share | null;
  inherited?: Share | null;
  ref?: Ref<HTMLDivElement>;
}
interface Preview {
  total: number;
  manifest: { id: string; title: string }[];
}

/** Separate ordinary resource links from explicitly published administrator shares. */
export const ShareLinks = observer(function ShareLinks({
  resource,
  share,
  inherited,
  ref,
}: Props) {
  const user = useCurrentUser();
  const team = useCurrentTeam();
  const can = usePolicy(resource);
  const { shares } = useStores();
  const isDocument = resource instanceof Document;
  const internalUrl = urlify(resource.path);
  const canPublish =
    user.isAdmin &&
    can.share &&
    team.sharing &&
    (isDocument ? resource.collection?.sharing : resource.sharing);
  const [children, setChildren] = useState(
    () =>
      share?.includeChildDocuments ??
      (isDocument ? resource.children.length > 0 : true)
  );
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [expiry, setExpiry] = useState(() => share?.expiresAt ?? "");
  const handleCopy = (url: string, ding = false) => {
    const shareTitle = isDocument ? resource.title : resource.displayName;
    const content = ding
      ? `「${shareTitle || "瑞玛知识库"}」 ${dingtalkLink(url)}`
      : url;
    if (copy(content)) {
      toast.success(ding ? "钉钉内打开链接已复制" : "链接已复制");
    } else {
      toast.error("复制失败，请重试");
    }
  };
  useEffect(() => {
    if (!canPublish) {
      return;
    }
    let active = true;
    setPreview(undefined);
    setError("");
    void client
      .post("/shares.preview", {
        ...(isDocument
          ? { documentId: resource.id }
          : { collectionId: resource.id }),
        includeChildDocuments: children,
        offset,
      })
      .then((result) => {
        if (active) {
          setPreview(result.data);
        }
      })
      .catch(() => {
        if (active) {
          setError("范围预览加载失败，请重新打开分享面板。");
        }
      });
    return () => {
      active = false;
    };
  }, [canPublish, resource.id, isDocument, children, offset]);
  const handlePublished = async (published: boolean) => {
    setBusy(true);
    try {
      if (share) {
        await share.save({ published, includeChildDocuments: children });
      } else {
        const values = {
          audience: "public" as const,
          published,
          includeChildDocuments: children,
        };
        await (isDocument
          ? shares.create({
              ...values,
              type: "document",
              documentId: resource.id,
            })
          : shares.create({
              ...values,
              type: "collection",
              collectionId: resource.id,
            }));
      }
      toast.success(published ? "公开分享已启用" : "公开分享已关闭");
    } catch (error) {
      toast.error(errToString(error));
    } finally {
      setBusy(false);
    }
  };
  const handleScope = async (checked: boolean) => {
    setBusy(true);
    try {
      if (share) {
        await share.save({ includeChildDocuments: checked });
      }
      setChildren(checked);
      setOffset(0);
    } catch (error) {
      toast.error(errToString(error));
    } finally {
      setBusy(false);
    }
  };
  const handleExpiry = async () => {
    if (!share) {
      return;
    }
    setBusy(true);
    try {
      await share.save({ expiresAt: expiry || null });
      toast.success("有效期已更新");
    } catch (error) {
      toast.error(errToString(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Container ref={ref}>
      <strong>内部链接</strong>
      <Text type="secondary" size="small">
        使用原有资料权限。收件人需登录，无权者仍需授权。
      </Text>
      <Actions>
        <Button neutral onClick={() => handleCopy(internalUrl)}>
          复制链接
        </Button>
        <Button neutral onClick={() => handleCopy(internalUrl, true)}>
          复制钉钉链接
        </Button>
      </Actions>
      {canPublish && (
        <Section>
          <Title>
            <strong>公开分享</strong>
            <Switch
              aria-label="启用公开分享"
              checked={share?.enabled ?? false}
              disabled={busy || (!share?.enabled && (!preview || !!error))}
              onChange={handlePublished}
            />
          </Title>
          <Text type="secondary" size="small">
            启用后，任何获得公开链接的人均可只读访问所选范围。
          </Text>
          {isDocument && (
            <label>
              <input
                type="checkbox"
                checked={children}
                disabled={busy}
                onChange={(event) => void handleScope(event.target.checked)}
              />
              包含所有下级文档（含后续新增或移入的已发布文档）
            </label>
          )}
          {!isDocument && (
            <Text size="small">包含集合内有效已发布文档及后续新增内容。</Text>
          )}
          {error && <p role="alert">{error}</p>}
          <details>
            <summary>
              公开范围：{preview ? `${preview.total} 篇` : "正在核对…"}
            </summary>
            <ul>
              {preview?.manifest.map((item) => (
                <li key={item.id}>{item.title}</li>
              ))}
            </ul>
            {preview && preview.total > 50 && (
              <Actions>
                <Button
                  neutral
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - 50))}
                >
                  上一页
                </Button>
                <Button
                  neutral
                  disabled={offset + 50 >= preview.total}
                  onClick={() => setOffset(offset + 50)}
                >
                  下一页
                </Button>
              </Actions>
            )}
          </details>
          {share && (
            <>
              <Text size="small">
                {share.isExpired
                  ? "公开链接已过期"
                  : share.expiresAt
                    ? `有效至 ${new Date(share.expiresAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`
                    : "未设置到期时间"}
              </Text>
              <label>
                到期时间{" "}
                <input
                  type="datetime-local"
                  value={expiry ? toLocalInput(expiry) : ""}
                  onChange={(event) =>
                    setExpiry(
                      event.target.value
                        ? new Date(event.target.value).toISOString()
                        : ""
                    )
                  }
                />
              </label>
              <Button neutral disabled={busy} onClick={handleExpiry}>
                保存有效期
              </Button>
              <Actions>
                <Button
                  neutral
                  disabled={!share.isActive}
                  onClick={() => handleCopy(share.url)}
                >
                  复制公开链接
                </Button>
                <Button
                  neutral
                  disabled={!share.isActive}
                  onClick={() => handleCopy(share.url, true)}
                >
                  复制公开钉钉链接
                </Button>
              </Actions>
              <Button
                neutral
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await shares.revoke(share);
                    toast.success("公开链接已撤销");
                  } catch (error) {
                    toast.error(errToString(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                永久撤销此公开链接
              </Button>
            </>
          )}
          {inherited?.isActive && (
            <Text size="small">
              另有上级公开分享覆盖此文档。当前链接的关闭不撤销上级分享。
            </Text>
          )}
        </Section>
      )}
    </Container>
  );
});

function toLocalInput(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
const Container = styled.div`
  display: grid;
  gap: 8px;
  padding: 12px 0;
  max-height: 65vh;
  overflow-y: auto;
  input {
    max-width: 100%;
  }
`;
const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`;
const Title = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
`;
const Section = styled.section`
  display: grid;
  gap: 10px;
  border-top: 1px solid ${(props) => props.theme.divider};
  padding-top: 14px;
  margin-top: 4px;
  ul {
    max-height: 180px;
    overflow: auto;
    padding-left: 22px;
  }
`;
