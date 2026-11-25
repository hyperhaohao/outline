import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import type { AttachmentPreviewState } from "@shared/types/attachmentPreviews";
import { errToString } from "@shared/utils/error";
import { sanitizeUrl } from "@shared/utils/urls";
import useQuery from "~/hooks/useQuery";
import { client } from "~/utils/ApiClient";
import Button from "~/components/Button";

interface PreviewResponse extends AttachmentPreviewState {
  url?: string;
  session?: string;
  canSelectEntry?: boolean;
}

/** Authenticated wrapper keeps all knowledge-base credentials outside the website iframe. */
export default function AttachmentPreview() {
  const { t } = useTranslation();
  const query = useQuery();
  const id = query.get("id") ?? "";
  const documentId = query.get("documentId") ?? undefined;
  const shareId = query.get("shareId") ?? undefined;
  const [preview, setPreview] = useState<
    PreviewResponse & { requestKey: string }
  >();
  const [entry, setEntry] = useState<string>();
  const [failure, setFailure] = useState<{
    requestKey: string;
    message: string;
  }>();
  const [generation, setGeneration] = useState(0);
  const requestKey = JSON.stringify([
    id,
    documentId,
    shareId,
    entry,
    generation,
  ]);
  const state = preview?.requestKey === requestKey ? preview : undefined;
  const error =
    failure?.requestKey === requestKey ? failure.message : undefined;
  const setError = useCallback(
    (message: string) => setFailure({ requestKey, message }),
    [requestKey, setFailure]
  );
  const requestGeneration = useRef(0);
  const prepare = useCallback(async () => {
    const response = await client.post<{ data: PreviewResponse }>(
      "/attachmentPreviews.prepare",
      { id, documentId, shareId, entry }
    );
    return response.data;
  }, [id, documentId, shareId, entry]);

  useEffect(() => {
    let active = true;
    const current = ++requestGeneration.current;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await prepare();
        if (!active || current !== requestGeneration.current) {
          return;
        }
        setPreview({ ...result, requestKey });
        setFailure(undefined);
        if (result.status === "queued") {
          timer = setTimeout(() => void poll(), 2000);
        }
      } catch (failure) {
        if (active) {
          setError(errToString(failure));
        }
      }
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [prepare, requestKey, setError]);

  useEffect(() => {
    const session = state?.session;
    if (!session) {
      return;
    }
    let active = true;
    const timer = setInterval(() => {
      void client
        .post("/attachmentPreviews.renew", { session })
        .catch((failure) => {
          if (active) {
            setError(errToString(failure));
            setPreview(undefined);
          }
        });
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [state?.session, setError]);

  const handleSelectEntry = async (selectedEntry: string) => {
    try {
      if (state?.canSelectEntry) {
        await client.post("/attachmentPreviews.select", {
          id,
          documentId,
          shareId,
          entry: selectedEntry,
        });
      }
      setEntry(selectedEntry);
    } catch (failure) {
      setError(errToString(failure));
    }
  };
  const handleRefresh = async () => {
    try {
      await client.post("/attachmentPreviews.retry", {
        id,
        documentId,
        shareId,
      });
      setGeneration((value) => value + 1);
    } catch (failure) {
      setError(errToString(failure));
    }
  };
  const download = shareId
    ? undefined
    : `/api/attachments.redirect?id=${encodeURIComponent(id)}`;

  return state?.url && !error ? (
    <PreviewFrame
      title={t("网页附件预览")}
      src={sanitizeUrl(state.url)}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="fullscreen"
      allowFullScreen
    />
  ) : (
    <Message>
      {error || state?.status === "failed" ? (
        <>
          <p role="alert">{error ?? state?.error}</p>
          <Button onClick={handleRefresh}>{t("重试")}</Button>
          {download && <a href={download}>{t("下载原文件")}</a>}
        </>
      ) : state?.status === "ready" ? (
        <>
          <p>{t("请选择需要打开的网页")}</p>
          {state.entries?.map((value) => (
            <Button key={value} onClick={() => void handleSelectEntry(value)}>
              {value}
            </Button>
          ))}
        </>
      ) : (
        <p role="status">{t("正在打开预览…")}</p>
      )}
    </Message>
  );
}

const Message = styled.main`
  display: flex;
  min-height: 100vh;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 12px;
  padding: 24px;
  box-sizing: border-box;
`;
const PreviewFrame = styled.iframe`
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  background: white;
`;
