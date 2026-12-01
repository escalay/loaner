/** The SDK's one way to call the API: JSON (or raw bytes) in, JSON out, a problem answer thrown as a `LoanerError`. */

export interface ClientOptions {
  /** The API's address, e.g. `http://localhost:4400` or `https://machines.example.com`. */
  url: string;
  /** A key (ADMIN_KEY, or one made with POST /api/keys); none for a server with auth open. */
  key?: string;
  /** A `fetch` to call it with (default the global one): tests pass the app's own. */
  fetch?: (request: Request) => Promise<Response> | Response;
}

/** An answer the API refused: its status, its problem `code`, and the `detail` that says what to change. */
export class LoanerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
  ) {
    super(`${status} ${code}: ${detail}`);
    this.name = "LoanerError";
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

export const httpOf = ({ url, key, fetch: send = (request) => fetch(request) }: ClientOptions) => {
  const base = url.replace(/\/$/, "");
  return async <T>(
    method: string,
    path: string,
    {
      body,
      query,
      bytes,
    }: {
      body?: unknown;
      query?: Query;
      bytes?: { data: Uint8Array<ArrayBuffer>; type: string };
    } = {},
  ) => {
    const address = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query ?? {}))
      if (value !== undefined) address.searchParams.set(name, String(value));
    const response = await send(
      new Request(address, {
        method,
        headers: {
          accept: "application/hal+json, application/json",
          ...(bytes
            ? { "content-type": bytes.type }
            : body === undefined
              ? {}
              : { "content-type": "application/json" }),
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        ...(bytes
          ? { body: bytes.data }
          : body === undefined
            ? {}
            : { body: JSON.stringify(body) }),
      }),
    );
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok)
      throw new LoanerError(
        response.status,
        String(json.code ?? "error"),
        String(json.detail ?? json.title ?? text),
      );
    return json as T;
  };
};

export type Http = ReturnType<typeof httpOf>;
