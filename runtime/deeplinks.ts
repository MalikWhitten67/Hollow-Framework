/**
 * Deep links and URL scheme handling.
 *
 * A deep link is a URL such as myapp://item/42?tab=details. Apps read the URL
 * the process was launched with (getInitialUrl / getLaunchUrls), listen for
 * links arriving while running (onOpenUrl), and register their scheme with the
 * OS (registerUrlScheme). On Windows the backend receives links through
 * WM_COPYDATA; Linux and Android hosts queue them on the shared URL queue that
 * pollUrlEvents() drains from the window tick.
 */
import type { HollowNative } from "./host";
import { getHollowHostOrNull } from "./host";

export interface ParsedDeepLink {
  /** Original URL string. */
  url: string;
  /** Lowercase scheme, for example "myapp". */
  scheme: string;
  /** Authority/host part for scheme://host/... links ("" when absent). */
  host: string;
  /** Raw path (starts with "/" for hierarchical links). */
  path: string;
  /** Decoded non-empty path segments. */
  segments: string[];
  /** Query string parameters (decoded, last value wins). */
  query: Record<string, string>;
  /** Fragment after "#" without the hash (decoded). */
  hash: string;
  /** Query parameters merged with key=value pairs from the fragment. */
  params: Record<string, string>;
}

export type UrlListener = (url: string, parsed: ParsedDeepLink | null) => void;

const SCHEME_URL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+$/;

/** True when the string looks like a scheme://... URL (deep link or web URL). */
export function isDeepLinkUrl(value: unknown): value is string {
  return typeof value === "string" && SCHEME_URL_RE.test(value.trim());
}

function safeDecode(value: string, plusAsSpace: boolean): string {
  const text = plusAsSpace ? value.replace(/\+/g, " ") : value;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function parseParamString(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!source) return out;
  for (const part of source.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq >= 0 ? part.slice(0, eq) : part;
    const rawValue = eq >= 0 ? part.slice(eq + 1) : "";
    const key = safeDecode(rawKey, true);
    if (!key) continue;
    out[key] = safeDecode(rawValue, true);
  }
  return out;
}

/**
 * Parses a deep-link URL into scheme, host, path segments, query and fragment.
 * Pure and host-free; returns null when the string has no URL scheme.
 */
export function parseDeepLink(url: string): ParsedDeepLink | null {
  if (typeof url !== "string") return null;
  const raw = url.trim();
  if (!raw) return null;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):([\s\S]*)$/.exec(raw);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1].toLowerCase();
  let rest = schemeMatch[2];
  let host = "";
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const boundary = rest.search(/[/?#]/);
    const authority = boundary < 0 ? rest : rest.slice(0, boundary);
    rest = boundary < 0 ? "" : rest.slice(boundary);
    const at = authority.lastIndexOf("@");
    host = safeDecode(at >= 0 ? authority.slice(at + 1) : authority, false);
  }
  let hash = "";
  const hashIndex = rest.indexOf("#");
  if (hashIndex >= 0) {
    hash = rest.slice(hashIndex + 1);
    rest = rest.slice(0, hashIndex);
  }
  let queryString = "";
  const queryIndex = rest.indexOf("?");
  if (queryIndex >= 0) {
    queryString = rest.slice(queryIndex + 1);
    rest = rest.slice(0, queryIndex);
  }
  const path = rest;
  const segments = path.split("/").filter(Boolean).map((part) => safeDecode(part, false));
  const query = parseParamString(queryString);
  const params = { ...query, ...parseParamString(hash) };
  return {
    url: raw,
    scheme,
    host,
    path,
    segments,
    query,
    hash: safeDecode(hash, false),
    params,
  };
}

/**
 * Returns the first deep-link URL among command-line style arguments
 * (Windows paths such as C:\\app.exe are ignored because they lack "://").
 */
export function findLaunchUrl(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    const trimmed = arg.trim();
    if (SCHEME_URL_RE.test(trimmed)) return trimmed;
  }
  return null;
}

let launchQueue: string[] | null = null;

function launchUrlsFromHost(): string[] {
  const host = getHollowHostOrNull();
  const raw = host?.launchUrls;
  if (!Array.isArray(raw)) return [];
  const urls: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim() && !urls.includes(entry.trim())) {
      urls.push(entry.trim());
    }
  }
  return urls;
}

function ensureLaunchQueue(): string[] {
  if (!launchQueue) launchQueue = launchUrlsFromHost();
  return launchQueue;
}

/** Deep-link URLs the app was launched with (without consuming them). */
export function getLaunchUrls(): string[] {
  return ensureLaunchQueue().slice();
}

/** First launch URL, or null when the app was started without one. */
export function getInitialUrl(): string | null {
  const queue = ensureLaunchQueue();
  return queue.length > 0 ? queue[0] : null;
}

/** Removes and returns the first unconsumed launch URL. */
export function consumeInitialUrl(): string | null {
  const queue = ensureLaunchQueue();
  return queue.length > 0 ? queue.shift() ?? null : null;
}

/** Clears the cached launch URL queue so the next read re-reads host.launchUrls (tests). */
export function resetDeepLinkState(): void {
  launchQueue = null;
}

const urlListeners = new Set<UrlListener>();

/** Subscribes to deep-link URLs arriving while the app is running. */
export function onOpenUrl(listener: UrlListener): () => void {
  urlListeners.add(listener);
  return () => {
    urlListeners.delete(listener);
  };
}

/** Parses a URL and delivers it to onOpenUrl() listeners; returns the parse result. */
export function dispatchOpenUrl(url: string): ParsedDeepLink | null {
  const parsed = parseDeepLink(url);
  for (const listener of Array.from(urlListeners)) {
    try {
      listener(url, parsed);
    } catch (error) {
      try { console.error("[Hollow] URL handler failed:", error); } catch { /* no console */ }
    }
  }
  return parsed;
}

/** Drains queued native deep-link URLs (hollow_poll_url) and delivers them. */
export function pollUrlEvents(native: HollowNative): string[] {
  const urls: string[] = [];
  if (typeof native.hollow_poll_url !== "function") return urls;
  for (;;) {
    let url: string | null = null;
    try {
      url = native.hollow_poll_url();
    } catch {
      break;
    }
    if (!url) break;
    urls.push(url);
    dispatchOpenUrl(url);
  }
  return urls;
}

/** Normalizes and validates a URL scheme ("MyApp://" -> "myapp"). */
export function normalizeUrlScheme(scheme: string): string | null {
  const cleaned = String(scheme ?? "").trim().toLowerCase().replace(/:\/\/?$/, "");
  return /^[a-z][a-z0-9+.-]*$/.test(cleaned) ? cleaned : null;
}

/** Registers a URL scheme with the host OS so links open this app. */
export async function registerUrlScheme(scheme: string): Promise<boolean> {
  const clean = normalizeUrlScheme(scheme);
  if (!clean) return false;
  const host = getHollowHostOrNull();
  if (!host?.registerUrlScheme) return false;
  try {
    return !!(await host.registerUrlScheme(clean));
  } catch {
    return false;
  }
}

/** Removes a previously registered URL scheme. */
export async function unregisterUrlScheme(scheme: string): Promise<boolean> {
  const clean = normalizeUrlScheme(scheme);
  if (!clean) return false;
  const host = getHollowHostOrNull();
  if (!host?.unregisterUrlScheme) return false;
  try {
    return !!(await host.unregisterUrlScheme(clean));
  } catch {
    return false;
  }
}
