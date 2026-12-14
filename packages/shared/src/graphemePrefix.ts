const graphemes =
  typeof Intl.Segmenter === "function"
    ? // oxlint-disable-next-line t3code/no-hermes-unsupported-apis -- Hermes uses the code-point fallback below.
      new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function graphemePrefix(text: string, limit: number): string {
  if (limit <= 0) return "";
  if (text.length <= limit) return text;

  let end = 0;
  if (graphemes === null) {
    for (const char of text) {
      const next = end + char.length;
      if (next > limit) break;
      end = next;
    }
  } else {
    // Include the code point at the cut without copying a potentially huge tail into ICU.
    const segments = graphemes.segment(text.slice(0, limit + 2));
    end = segments.containing(limit)?.index ?? 0;
    // Segmenter can put a dependent vowel sign (Myanmar ါ) in its own cluster.
    while (end > 0 && /^\p{M}/u.test(text.slice(end, end + 2))) {
      end = segments.containing(end - 1)?.index ?? 0;
    }
    return text.slice(0, end);
  }

  // The code-point fallback still does not end before a dependent mark.
  while (end > 0 && /^\p{M}/u.test(text.slice(end, end + 2))) {
    end -= 1;
    while (end > 0 && (text.charCodeAt(end) & 0xfc00) === 0xdc00) end -= 1;
  }
  return text.slice(0, end);
}
