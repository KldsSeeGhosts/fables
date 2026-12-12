import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFileName,
  htmlRenderFrameHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, Var } from "gt-react";
import { useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { observeResize } from "~/lib/observeResize";

const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each render's page last reported, so a remounted frame opens at it before its page loads.
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(attachmentId: string, height: number) {
  measuredContentHeights.delete(attachmentId);
  measuredContentHeights.set(attachmentId, height);
  if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
    const oldest = measuredContentHeights.keys().next().value;
    if (oldest !== undefined) measuredContentHeights.delete(oldest);
  }
}

export function HtmlRenderFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const { attachmentId, title } = props.htmlRender;
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const observeBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
  };
  // Client fonts can exceed the server-measured height and cause nested scrolling.
  const [contentHeight, setContentHeight] = useState(() =>
    measuredContentHeights.get(attachmentId),
  );
  const height = htmlRenderFrameHeight(props.htmlRender, width, contentHeight);
  const fileName = htmlRenderFileName(title);
  const resource = {
    _tag: "attachment" as const,
    attachmentId,
    fileName,
    mimeType: "text/html",
    disposition: "inline" as const,
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [src, setSrc] = useState<string | null>(null);
  const assetUrl = useLongLivedAssetUrl(src === null ? props.environmentId : null, resource);
  if (src === null && assetUrl._tag === "Success") setSrc(assetUrl.url);

  return (
    <div ref={observeBox} className="relative" style={{ height }}>
      {src !== null ? (
        <HtmlRenderDocument
          src={src}
          title={title}
          threadRef={props.threadRef}
          className="block size-full"
          containScroll
          onContentHeight={(height) => {
            rememberContentHeight(attachmentId, height);
            setContentHeight(height);
          }}
          onFullscreenChange={props.onFullscreenChange}
        />
      ) : assetUrl._tag === "Failure" ? (
        <p className="flex size-full items-center justify-center text-muted-foreground text-meta">
          <T>
            Unable to load <Var>{title}</Var>
          </T>
        </p>
      ) : null}
    </div>
  );
}
