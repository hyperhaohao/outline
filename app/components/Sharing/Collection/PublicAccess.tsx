import type { Ref } from "react";
import type Collection from "~/models/Collection";
import type Share from "~/models/Share";
import { ShareLinks } from "../components/ShareLinks";

/** Copy ordinary collection URLs without creating a share grant. */
export function PublicAccess({
  collection,
  share,
  ref,
}: {
  collection: Collection;
  share: Share | null | undefined;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <ShareLinks
      key={`${collection.id}:${share?.id ?? "new"}`}
      ref={ref}
      resource={collection}
      share={share}
    />
  );
}
