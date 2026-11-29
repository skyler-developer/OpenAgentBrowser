// Search-engine suggestions for the omnibox dropdown (matrix D4), fetched in the main process so
// the renderer never talks to third parties (no CORS, and requests stay off the page's network).

import type { SearchEngine } from "../shared/ipc";

const TIMEOUT_MS = 1500;

const SUGGEST_URL: Record<SearchEngine, (query: string) => string> = {
  google: (query) => `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query)}`,
  duckduckgo: (query) => `https://duckduckgo.com/ac/?type=list&q=${encodeURIComponent(query)}`,
  bing: (query) => `https://api.bing.com/osjson.aspx?query=${encodeURIComponent(query)}`,
};

/** Returns up to `limit` suggestions; network failure degrades to an empty list (the dropdown
 * still shows history rows). */
export async function fetchSuggestions(query: string, engine: SearchEngine, limit = 5): Promise<string[]> {
  const text = query.trim();
  if (!text) return [];
  try {
    const response = await fetch(SUGGEST_URL[engine](text), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) return [];
    const body = (await response.json()) as unknown;
    return parseSuggestions(body, text, limit);
  } catch {
    return [];
  }
}

/** Google (client=firefox) and Bing return [query, [suggestions]]; DuckDuckGo returns [{phrase}]. */
function parseSuggestions(body: unknown, query: string, limit: number): string[] {
  let items: unknown[] = [];
  if (Array.isArray(body) && Array.isArray(body[1])) items = body[1];
  else if (Array.isArray(body)) items = body;
  const out: string[] = [];
  for (const item of items) {
    const text = typeof item === "string" ? item : item && typeof item === "object" && "phrase" in item ? String((item as { phrase: unknown }).phrase) : "";
    if (text && text.toLowerCase() !== query.toLowerCase() && !out.includes(text)) out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}
