import {
  normalizeTarget,
  SUGGESTED_TOPICS,
  type Post,
  type Topping,
} from "@repo/core";

const MAX_SUGGESTIONS = 6;

export interface ToppingSuggestion {
  kind: "semantic" | "person";
  label: string;
  target: string;
  source: "local" | "fallback";
}

function suggestionKey(kind: Topping["kind"], target: string): string {
  const normalized =
    kind === "semantic"
      ? normalizeTarget(target)
      : target.trim().normalize("NFKC");
  return `${kind}:${normalized}`;
}

export function recipeToppingSuggestions(
  posts: readonly Post[],
  existing: readonly Topping[],
): ToppingSuggestion[] {
  const used = new Set(
    existing.map((topping) => suggestionKey(topping.kind, topping.target)),
  );
  const seen = new Set<string>();
  const local: ToppingSuggestion[] = [];

  const addLocal = (suggestion: ToppingSuggestion) => {
    const key = suggestionKey(suggestion.kind, suggestion.target);
    if (used.has(key) || seen.has(key) || local.length >= MAX_SUGGESTIONS)
      return;
    seen.add(key);
    local.push(suggestion);
  };

  for (const post of posts) {
    for (const topic of post.topics) {
      addLocal({
        kind: "semantic",
        label: `#${topic}`,
        target: topic,
        source: "local",
      });
    }
    addLocal({
      kind: "person",
      label: post.author.handle,
      target: post.author.id,
      source: "local",
    });
  }

  if (local.length > 0) return local;

  return SUGGESTED_TOPICS.filter(
    (topic) => !used.has(suggestionKey("semantic", topic)),
  )
    .slice(0, MAX_SUGGESTIONS)
    .map((topic) => ({
      kind: "semantic" as const,
      label: `#${topic}`,
      target: topic,
      source: "fallback" as const,
    }));
}
