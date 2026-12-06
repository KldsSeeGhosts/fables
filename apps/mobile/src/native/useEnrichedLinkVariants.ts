import { modelChipIcon } from "../lib/contextChipIconSource";
import { useMemo } from "react";
import {
  assistantCitationLabel,
  parseAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";
import { Image } from "react-native";
import type { LinkPillContent, MarkdownStyle } from "react-native-enriched-markdown";
import type { ComposerContextRecord } from "@t3tools/contracts";
import type { MessageResolver } from "../i18n/messages";
import {
  contextChipAccent,
  contextChipIconTints,
  contextChipPresentation,
} from "../lib/composerChipPresentation";
import { CONTEXT_CHIP_ICON_SOURCES } from "../lib/contextChipIcons.generated";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { contextChipIconSource } from "../lib/contextChipIconSource";
import { markdownFileIconSource } from "../lib/markdownFileIcons";
import { markdownLinkIcon } from "../lib/markdownLinkIcons";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import { resolveMarkdownFileIcon, resolveMarkdownLinkPresentation } from "../lib/markdownLinks";
import type {
  MarkdownLinkCustomization,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";
import {
  enrichedContextLinkPresentation,
  enrichedLinkVariantPattern,
  enrichedModelReference,
  enrichedSkillReference,
  enrichedThreadLinkPresentation,
} from "../lib/enrichedLinkPresentation";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";

function chipCustomization(
  chip: ReturnType<typeof enrichedContextLinkPresentation>,
): MarkdownLinkCustomization | undefined {
  if (!chip) return undefined;
  return {
    label: chip.label,
    icon: contextChipIconSource(chip.icon),
    chip: { accent: chip.accent, tintsIcon: contextChipIconTints(chip.icon) },
  };
}

export function enrichedContextLinkCustomization(
  href: string,
  records?: ReadonlyArray<ComposerContextRecord>,
  resolve?: MessageResolver,
  locale?: string,
) {
  return chipCustomization(enrichedContextLinkPresentation(href, records, resolve, locale));
}

export function enrichedThreadLinkCustomization(href: string) {
  return chipCustomization(enrichedThreadLinkPresentation(href));
}

export function withChipIcon(
  customization: MarkdownLinkCustomization | undefined,
  iconUri: string | undefined,
): MarkdownLinkCustomization | undefined {
  return iconUri && customization?.chip
    ? {
        ...customization,
        icon: { uri: iconUri },
        chip: { ...customization.chip, tintsIcon: false },
      }
    : customization;
}

function presentation(
  url: string,
  props: Pick<SelectableMarkdownTextProps, "linkCustomization" | "skills" | "models" | "textStyle">,
): MarkdownLinkCustomization | undefined {
  const custom = props.linkCustomization?.(url);
  if (custom) return custom;
  const citation = parseAssistantCitationHref(url);
  if (citation)
    return {
      label: assistantCitationLabel(citation),
      icon: CONTEXT_CHIP_ICON_SOURCES["message-circle"],
      chip: { accent: contextChipPresentation("citation").accent, tintsIcon: true },
    };
  const context = enrichedContextLinkCustomization(url);
  if (context) return context;
  const skill = enrichedSkillReference(url, props.skills);
  if (skill)
    return {
      label: formatProviderSkillDisplayName(skill),
      icon: CONTEXT_CHIP_ICON_SOURCES.skill,
      chip: { accent: contextChipPresentation("skill").accent, tintsIcon: true },
    };
  const model = enrichedModelReference(url, props.models);
  if (model) {
    const icon = modelChipIcon(model);
    return {
      label: model.label,
      icon: icon.source,
      chip: {
        accent: icon.accent,
        tintsIcon: icon.tintsIcon,
      },
    };
  }
  const link = resolveMarkdownLinkPresentation(url);
  if (link.kind === "file")
    return {
      label: link.label,
      icon: markdownFileIconSource(link.icon),
      chip: { accent: contextChipPresentation("mention").accent, tintsIcon: false },
    };
  const icon = link.kind === "external" ? markdownLinkIcon(link.host) : null;
  if (props.textStyle.accentChipBackground && mediaKindFromPath(url) === "image") {
    return {
      color: props.textStyle.linkColor,
      ...(icon ? { icon: icon.source, iconTintColor: props.textStyle.linkColor } : {}),
    };
  }
  return icon
    ? {
        color: props.textStyle.linkColor,
        icon: icon.source,
        ...(icon.tints ? { iconTintColor: props.textStyle.linkColor } : {}),
      }
    : undefined;
}

const EMPTY_LINKS: ReadonlyMap<string, MarkdownLinkCustomization> = new Map();
const EMPTY_LINK_VARIANTS: NonNullable<MarkdownStyle["linkVariants"]> = {};
const EMPTY_LINK_PILL_CONTENT: Record<string, LinkPillContent> = {};

export function useEnrichedLinkVariants(
  urls: ReadonlyArray<string>,
  props: SelectableMarkdownTextProps,
  fileHrefs: ReadonlySet<string>,
) {
  const { linkCustomization, skills, models, textStyle, fileEmbedLabel } = props;
  const accentInk = textStyle.accentChipBackground ? textStyle.color : undefined;
  const theme = useUniwindTheme();
  const { fontFamilies } = useAppearancePreferences();
  const links = useMemo<ReadonlyMap<string, MarkdownLinkCustomization>>(() => {
    if (urls.length === 0) return EMPTY_LINKS;
    const byUrl = new Map<string, MarkdownLinkCustomization>();
    for (const url of urls) {
      if (byUrl.has(url)) continue;
      const label = fileHrefs.has(url) ? fileEmbedLabel?.(url, false) : null;
      const value = label
        ? {
            label,
            color: textStyle.fileTextColor,
            icon: markdownFileIconSource(resolveMarkdownFileIcon(label)),
          }
        : presentation(url, { linkCustomization, skills, models, textStyle });
      if (value) byUrl.set(url, value);
    }
    return byUrl.size === 0 ? EMPTY_LINKS : byUrl;
  }, [urls, linkCustomization, skills, models, textStyle, fileHrefs, fileEmbedLabel]);
  const chipForegrounds = useMemo(
    () =>
      new Map(
        [...links].map(([url, link]) => [
          url,
          link.chip
            ? (accentInk ??
              contextChipAccent(link.chip.accent, theme, textStyle.color) ??
              textStyle.color)
            : undefined,
        ]),
      ),
    [accentInk, links, textStyle, theme],
  );
  const icons = useMemo(
    () =>
      new Map(
        [...links].map(([url, link]) => [
          url,
          {
            iconUri: link.icon ? Image.resolveAssetSource(link.icon)?.uri : undefined,
            iconTintColor:
              accentInk && link.label !== undefined
                ? accentInk
                : link.chip?.tintsIcon
                  ? chipForegrounds.get(url)
                  : link.iconTintColor,
          },
        ]),
      ),
    [accentInk, chipForegrounds, links],
  );
  // A link that shows its own text wraps with its icon in front; a pill is one unbreakable box,
  // so only links that swap in a short label become pills.
  const mediumFontFamily = fontFamilies.medium;
  const linkVariants = useMemo<MarkdownStyle["linkVariants"]>(
    () =>
      links.size === 0
        ? EMPTY_LINK_VARIANTS
        : Object.fromEntries(
            [...links].map(([url, link]) => {
              const chipForeground = chipForegrounds.get(url);
              const icon = icons.get(url);
              const inlineIconUri = link.label === undefined && icon?.iconUri;
              const filled =
                textStyle.accentChipBackground !== undefined &&
                (link.label !== undefined || mediaKindFromPath(url) === "image");
              return [
                enrichedLinkVariantPattern(url),
                {
                  ...(inlineIconUri
                    ? { inlineIcon: { iconUri: inlineIconUri, iconTintColor: icon.iconTintColor } }
                    : link.label !== undefined
                      ? {
                          pill: {
                            borderColor: "transparent",
                            borderWidth: 0,
                            borderRadius: 6,
                            paddingHorizontal: 5,
                            paddingVertical: 2,
                          },
                        }
                      : {}),
                  fontFamily:
                    filled || chipForeground
                      ? mediumFontFamily
                      : (textStyle.linkFontFamily ?? textStyle.fontFamily),
                  color: chipForeground ?? link.color ?? textStyle.fileTextColor,
                  underline: textStyle.linkUnderline ?? false,
                  backgroundColor: filled ? textStyle.accentChipBackground : "transparent",
                },
              ];
            }),
          ),
    [chipForegrounds, mediumFontFamily, icons, links, textStyle],
  );
  // Native LinkRenderer reads linkPillContent only for pill variants (links with a replacement label).
  const linkPillContent = useMemo<Record<string, LinkPillContent>>(() => {
    const entries: Array<[string, LinkPillContent]> = [];
    for (const [url, link] of links) {
      if (link.label !== undefined) {
        entries.push([url, { label: link.label, ...icons.get(url) }]);
      }
    }
    return entries.length === 0 ? EMPTY_LINK_PILL_CONTENT : Object.fromEntries(entries);
  }, [icons, links]);
  return { linkVariants, linkPillContent };
}
