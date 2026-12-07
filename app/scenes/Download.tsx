import { observer } from "mobx-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import styled from "styled-components";
import { downloadApiPath, type DownloadKind } from "@shared/utils/download";
import Button from "~/components/Button";
import Heading from "~/components/Heading";
import Text from "~/components/Text";
import { setPostLoginPath } from "~/hooks/useLastVisitedPath";
import useStores from "~/hooks/useStores";
import { client } from "~/utils/ApiClient";
import { AuthorizationError, NotFoundError } from "~/utils/errors";

/** Resume a protected download in the current browser after its own login. */
function Download() {
  const { kind, id } = useParams<{ kind: DownloadKind; id: string }>();
  const location = useLocation();
  const { auth } = useStores();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const startedFor = useRef("");
  const valid =
    ["file-operation", "attachment"].includes(kind) &&
    /^[0-9a-f-]{36}$/i.test(id);
  const denied = new URLSearchParams(location.search).get("error");
  const handleDownload = useCallback(async () => {
    if (!valid || busy) {
      return;
    }
    setBusy(true);
    setMessage("正在核验下载权限…");
    try {
      if (kind === "file-operation") {
        await client.post("/fileOperations.info", { id });
      }
      setMessage("已请求下载。如浏览器未开始下载，可再次点击下方按钮。");
      window.location.assign(downloadApiPath(kind, id));
    } catch (error) {
      setMessage(
        error instanceof AuthorizationError
          ? "当前账号无权下载，或审批已过期、撤销。请使用获批账号登录，或重新申请权限。"
          : error instanceof NotFoundError
            ? "文件不存在、已失效或当前账号无权查看。"
            : "下载暂时无法开始，请稍后重试。"
      );
    } finally {
      setBusy(false);
    }
  }, [kind, id, valid, busy]);
  useEffect(() => {
    const key = `${auth.user?.id}:${kind}:${id}`;
    if (
      auth.authenticated &&
      !auth.isFetching &&
      valid &&
      !denied &&
      startedFor.current !== key
    ) {
      startedFor.current = key;
      void handleDownload();
    }
  }, [
    auth.authenticated,
    auth.isFetching,
    auth.user?.id,
    kind,
    id,
    valid,
    denied,
    handleDownload,
  ]);
  const handleLogin = () => {
    setPostLoginPath(location.pathname, { tabOnly: false });
    window.location.assign("/");
  };
  return (
    <Container>
      <Heading>下载文件</Heading>
      {!valid ? (
        <Text role="alert">下载链接无效。</Text>
      ) : auth.isFetching ? (
        <Text>正在检查登录状态…</Text>
      ) : !auth.authenticated ? (
        <>
          <Text>
            请先登录瑞玛知识库。登录成功后将自动继续本次下载，并重新校验资料和审批权限。
          </Text>
          <Button onClick={handleLogin}>登录后继续下载</Button>
        </>
      ) : (
        <>
          <Text role="status">
            {denied === "permission"
              ? "当前账号无权下载，或审批已失效。请联系管理员或重新申请。"
              : denied
                ? "文件不存在、已失效或当前账号无权查看。"
                : message}
          </Text>
          <Button onClick={handleDownload} disabled={busy}>
            {busy ? "正在检查…" : "重新尝试下载"}
          </Button>
        </>
      )}
    </Container>
  );
}
const Container = styled.main`
  max-width: 560px;
  margin: 12vh auto;
  padding: 24px;
`;
export default observer(Download);
