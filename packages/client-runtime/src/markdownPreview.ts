import { parseUrl } from "@t3tools/shared/url";
import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

function previewText(node: Root | RootContent): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
    case "code":
      return node.value;
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "link": {
      const label = node.children.map(previewText).join("");
      return /^(?:https?:\/\/|www\.)\S+$/i.test(label)
        ? parseUrl(node.url)?.hostname || label
        : label;
    }
    case "paragraph":
    case "heading":
    case "tableCell":
    case "emphasis":
    case "strong":
    case "delete":
    case "linkReference":
      return node.children.map(previewText).join("");
    default:
      return "children" in node ? node.children.map(previewText).join(" ") : " ";
  }
}

export function markdownToPreview(markdown: string): string {
  return previewText(parser.parse(markdown)).replace(/\s+/g, " ").trim();
}
