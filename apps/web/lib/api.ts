import { API_URL } from "./config";

/** Registered by AuthProvider so the client never hardcodes token storage. */
let tokenGetter: (() => Promise<string | null>) | null = null;
export function registerTokenGetter(fn: () => Promise<string | null>) {
  tokenGetter = fn;
}

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** Like apiFetch, but returns the raw response body (e.g. synthesized speech). */
export async function apiFetchBlob(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<Blob> {
  const token = tokenGetter ? await tokenGetter() : null;
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body = init.body;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, body });
  if (!res.ok) throw new ApiRequestError(res.status, `${res.status} ${res.statusText}`);
  return res.blob();
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  const token = tokenGetter ? await tokenGetter() : null;
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  let body = init.body;
  if (init.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.json);
  }

  const res = await fetch(`${API_URL}${path}`, { ...init, headers, body });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let code: string | undefined;
    let details: unknown;
    try {
      const data = (await res.json()) as { message?: string; code?: string; details?: unknown };
      if (data.message) message = data.message;
      code = data.code;
      details = data.details;
    } catch {
      // keep default message
    }
    throw new ApiRequestError(res.status, message, code, details);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** Name of the OAuth popup - the return page checks it to know it should close itself. */
export const SOCIAL_CONNECT_WINDOW = "catgpt-social-connect";
export const SOCIAL_CHANNEL = "catgpt-social";

/**
 * Must be called synchronously inside the click handler: browsers only allow a
 * popup opened during the user gesture, and the OAuth URL arrives from an async
 * request. The caller navigates it once the URL is known.
 */
export function openSocialConnectPopup(): Window | null {
  return window.open("about:blank", SOCIAL_CONNECT_WINDOW, "popup=yes,width=560,height=700");
}

/**
 * POST that reads an NDJSON response line by line (used for streamed agent
 * turns). Errors before the stream opens arrive as normal JSON errors.
 */
export async function apiStream<E>(path: string, json: unknown, onEvent: (e: E) => void, signal?: AbortSignal): Promise<void> {
  const token = tokenGetter ? await tokenGetter() : null;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_URL}${path}`, { method: "POST", headers, body: JSON.stringify(json), signal });
  if (!res.ok || !res.body) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data.message) message = data.message;
    } catch {
      // keep default message
    }
    throw new ApiRequestError(res.status, message);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as E);
    }
  }
  if (buf.trim()) onEvent(JSON.parse(buf) as E);
}

/**
 * Multipart POST with upload progress (0..1) - fetch can't report upload
 * progress, so big files (creator videos) go through XMLHttpRequest.
 */
export async function apiUpload<T>(path: string, form: FormData, onProgress?: (f: number) => void): Promise<T> {
  const token = tokenGetter ? await tokenGetter() : null;
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${path}`);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiRequestError(0, "Upload failed: check your connection and try again"));
    xhr.onload = () => {
      type ErrBody = { message?: string; code?: string; details?: unknown };
      let data: ErrBody | null;
      try {
        data = JSON.parse(xhr.responseText) as ErrBody;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiRequestError(xhr.status, data?.message ?? `${xhr.status} ${xhr.statusText}`, data?.code, data?.details));
    };
    xhr.send(form);
  });
}
