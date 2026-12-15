import { AxiError } from "axi-sdk-js";
import { loginHint } from "./auth.ts";

const BASE = "https://api.sos-contador.com/api-comunidad";

// Exact HTTP 200 errors observed on /cuit/listado (jwt) and /producto/listado (jwtc).
// Generic JSON parse errors can also come from request bodies, so do not match them.
const TOKEN_ERRORS: Record<string, true> = {
  "Error: No token supplied": true,
  "Error: Not enough or too many segments": true,
  "Error: Algorithm not supported": true,
  "Error: Signature verification failed": true,
};

export type RequestOptions = {
  method?: string;
  token?: string;
  body?: unknown;
  usuario?: string;
  /** Return a non-JSON body as a Buffer (PDFs) instead of text. */
  binary?: boolean;
  /** Return HTTP 200 responses this matches as they are, even with an {"error"}. */
  accept?: (data: unknown) => boolean;
};

/** Calls the SOS Contador API and returns parsed JSON, translating failures into AxiErrors. */
export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const url = (process.env.SOSC_API_URL || BASE).replace(/\/$/, "") + path;
  const method = opts.method ?? "GET";
  const init = {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    // undefined when there is no body (lib.d.ts types it as string)
    body: JSON.stringify(opts.body) as string | undefined,
  };
  let res: Response;
  let bytes: Buffer;
  try {
    res = await fetch(url, init);
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (error) {
    throw new AxiError(`Could not reach the SOS Contador API (${(error as Error).message})`, "NETWORK_ERROR", [
      "Check the network connection and retry",
    ]);
  }

  const raw = bytes.toString();
  let data: unknown = raw;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    // non-JSON body, keep raw text
  }
  const binary = opts.binary && typeof data === "string";
  if (process.env.SOSC_DEBUG) {
    const shown = opts.binary ? `<${bytes.length} bytes>` : redact(raw);
    process.stderr.write(`[sosc-axi] ${method} ${path} -> ${res.status}\n${shown}\n`);
  }

  const bodyError = (data as { error?: unknown } | null)?.error;
  const authBody =
    res.status === 200 &&
    typeof bodyError === "string" &&
    (Object.hasOwn(TOKEN_ERRORS, bodyError) ||
      (method === "POST" && path === "/login" && bodyError === "Error: Usuario o clave no válidos"));
  if (res.status === 401 || res.status === 403 || authBody) {
    throw new AxiError(`Not authorized: ${apiMessage(data) ?? `HTTP ${res.status}`}`, "AUTH_REQUIRED", [
      loginHint(opts.usuario),
    ]);
  }
  // The API reports most failures as HTTP 200 with {"error": "Error: ..."}.
  if (!res.ok || (typeof bodyError === "string" && !(res.status === 200 && opts.accept?.(data)))) {
    const message = apiMessage(data) ?? `HTTP ${res.status}`;
    // The server times out its own requests (30 s) yet often finishes them: live DELETEs went through.
    const timeout = /timeout/i.test(message) && method !== "GET";
    throw new AxiError(
      `SOS Contador: ${message}`,
      "API_ERROR",
      timeout ? ["The change may have gone through: check it before retrying"] : [],
    );
  }
  return (binary ? bytes : data) as T;
}

function apiMessage(data: unknown): string | undefined {
  if (typeof data === "string") return data.trim().slice(0, 300) || undefined;
  if (data) {
    const d = data as Record<string, unknown>;
    const msg = d.mensaje ?? d.message ?? d.error ?? d.msg;
    if (typeof msg === "string") return msg.replace(/^error:\s*/i, "");
  }
  return undefined;
}

const redact = (s: string) => s.replace(/("jwtc?"\s*:\s*")[^"]+/gi, "$1<redacted>");
