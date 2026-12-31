/**
 * Networking API. Works on both hosts:
 *   - Bun: global fetch (host-bun.ts).
 *   - QuickJS/Android: __hollowHost.httpRequest backed by Java's HttpURLConnection
 *     on a worker thread (android_jni.c).
 */
import { getHollowHost } from "./host";
import { decodeBase64, encodeBase64 } from "./image-source";
import { decodeUtf8 } from "./image-info";

export interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Minimal Response-like object returned by fetch(). */
export class HttpResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly error?: string;
  private readonly body: Uint8Array;

  constructor(status: number, url: string, headers: Record<string, string>, body: Uint8Array, error?: string) {
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.url = url;
    this.headers = headers;
    this.body = body;
    this.error = error;
  }

  /** Body bytes length. */
  get byteLength(): number {
    return this.body.length;
  }

  /** Body as UTF-8 text. */
  text(): string {
    return decodeUtf8(this.body);
  }

  /** Body parsed as JSON. */
  json<T = unknown>(): T {
    return JSON.parse(this.text()) as T;
  }

  /** Body as bytes (copy). */
  bytes(): Uint8Array {
    return new Uint8Array(this.body);
  }

  /** Body as an ArrayBuffer slice. */
  arrayBuffer(): ArrayBuffer {
    return this.body.slice().buffer as ArrayBuffer;
  }
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

/**
 * Performs an HTTP(S) request. Network errors resolve to a response with
 * status 0 and an error message instead of throwing, mirroring browser fetch
 * failures; malformed arguments reject.
 */
export async function fetch(url: string, options: FetchOptions = {}): Promise<HttpResponse> {
  if (typeof url !== "string" || !url) throw new TypeError("Hollow fetch: url must be a non-empty string");
  const host = getHollowHost();
  if (!host.fetch) throw new Error("Hollow: this host does not provide networking (host.fetch is missing).");
  const request = {
    method: (options.method ?? "GET").toUpperCase(),
    url,
    headers: { ...(options.headers ?? {}) },
    body: options.body,
  };
  const response = await host.fetch(request);
  return new HttpResponse(response.status, response.url || url, response.headers || {}, response.body ?? new Uint8Array(), response.error);
}

/** Convenience: fetch a URL and parse the JSON body. */
export async function fetchJson<T = unknown>(url: string, options: FetchOptions = {}): Promise<T> {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error("Hollow fetch: HTTP " + response.status + (response.error ? " (" + response.error + ")" : ""));
  return response.json<T>();
}

// Re-exported so host adapters can share the encoding helpers.
export { decodeBase64, encodeBase64, decodeUtf8, headerValue };
