import type { Ref } from "react";
import type Document from "~/models/Document";
import type Share from "~/models/Share";
import { ShareLinks } from "../components/ShareLinks";

/** Internal resource links and administrator-only public publication controls. */
export default function PublicAccess({
  document,
  share,
  sharedParent,
  ref,
}: {
  document: Document;
  share: Share | null | undefined;
  sharedParent: Share | null | undefined;
  ref?: Ref<HTMLDivElement>;
  onRequestClose?: () => void;
}) {
  return (
    <ShareLinks
      key={`${document.id}:${share?.id ?? "new"}`}
      ref={ref}
      resource={document}
      share={share}
      inherited={sharedParent}
    />
  );
}
