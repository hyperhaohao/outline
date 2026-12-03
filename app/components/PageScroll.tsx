import * as React from "react";
import styled from "styled-components";
import useMediaQuery from "~/hooks/useMediaQuery";
import useMobile from "~/hooks/useMobile";
import { useLocationSelector } from "~/hooks/useLocationSelector";
import { shouldDisplayIcp } from "~/utils/shouldDisplayIcp";
import ScrollContext from "./ScrollContext";
import { IcpFooter } from "./IcpFooter";

type Props = {
  children: React.ReactNode;
};

const StableWrapper = styled.div<{
  $shouldApplyMobileStyles: boolean;
  $showIcp: boolean;
}>`
  ${({ $showIcp }) =>
    $showIcp
      ? "display: flex; flex-direction: column; min-height: 100vh; width: 100%;"
      : "display: contents;"}

  ${({ $shouldApplyMobileStyles, $showIcp }) =>
    $shouldApplyMobileStyles
      ? `
        display: ${$showIcp ? "flex" : "block"};
        width: 100vw;
        height: 100vh;
        overflow: auto;
        -webkit-overflow-scrolling: touch;
      `
      : ""}
`;

const RouteContent = styled.div<{ $showIcp: boolean }>`
  ${({ $showIcp }) =>
    $showIcp ? `
      display: flex;
      flex-direction: column;
      flex: 1 0 auto;
      min-height: 0;
      & > * { flex-grow: 1; }
    ` : "display: contents;"}
`;

/**
 * A component that wraps its children in a scrollable container on mobile devices.
 * This allows us to place a fixed toolbar at the bottom of the page in the document
 * editor, which would otherwise be obscured by the on-screen keyboard.
 *
 * On desktop devices, the children are rendered directly without any wrapping.
 */
const PageScroll = ({ children }: Props) => {
  const isMobile = useMobile();
  const isPrinting = useMediaQuery("print");
  const showIcp = useLocationSelector(
    (location) => shouldDisplayIcp(location.pathname)
  ) && !isPrinting;
  const ref = React.useRef<HTMLDivElement>(null);

  const shouldApplyMobileStyles = isMobile && !isPrinting;

  return (
    <ScrollContext.Provider value={shouldApplyMobileStyles ? ref : undefined}>
      <StableWrapper
        ref={ref}
        $shouldApplyMobileStyles={shouldApplyMobileStyles}
        $showIcp={showIcp}
      >
        <RouteContent $showIcp={showIcp}>{children}</RouteContent>
        {showIcp ? <IcpFooter /> : null}
      </StableWrapper>
    </ScrollContext.Provider>
  );
};

export default PageScroll;
