// The site blocklist: domains the user declared off-limits to the agent (settings page). Navigation and
// any tool call that carries a URL to such a host are withheld in both modes. Matching is by host
// suffix, so "example.com" covers "mail.example.com".

import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export interface SiteBlocklistOptions {
  /** Current list; read on every call so settings changes apply immediately. */
  blockedSites(): readonly string[];
  /** Called for every refused call so the host can show it. */
  onBlocked(info: { host: string }): void;
}

/** True when `host` equals or is a subdomain of one of the blocked domains. */
export function isBlockedHost(host: string, blocked: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return blocked.some((raw) => {
    const domain = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    if (!domain) return false;
    return h === domain || h.endsWith(`.${domain}`);
  });
}

/** Withholds tool calls whose `url` points at a blocked site. */
export function createSiteBlocklist(options: SiteBlocklistOptions): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      const url = (event.input as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") return undefined;
      let host: string;
      try {
        host = new URL(url).host;
      } catch {
        return undefined;
      }
      if (!isBlockedHost(host, options.blockedSites())) return undefined;
      options.onBlocked({ host });
      return { block: true, reason: `${host} is on the user's list of sites the agent may not access. Tell the user and stop.` };
    });
  };
}
