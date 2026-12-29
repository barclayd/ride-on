// The deployed release is identified by GET /health. Its date never goes in the URL.
export const productionApiUrl = 'https://api.ride-on.cc';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type ApiInit = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
};

type Problem = { code?: string; message?: string };

// Each client says where the API is and where it keeps the rider's token.
export const createApi =
  ({
    baseUrl,
    getToken,
    setToken,
  }: {
    baseUrl: string;
    getToken: () => Promise<string | null | undefined>;
    setToken: (token: string) => Promise<unknown>;
  }) =>
  async <T>(path: string, init: ApiInit = {}): Promise<T> => {
    const headers: Record<string, string> = { ...init.headers };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (init.auth !== false) {
      const token = await getToken();
      if (token) headers.authorization = `Bearer ${token}`;
    }
    const res = await fetch(baseUrl + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    // Sessions refresh after a day of use; keep the newest token.
    const refreshed = res.headers.get('set-auth-token');
    if (refreshed) await setToken(refreshed);
    const json: unknown =
      res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const body = (json ?? {}) as Problem & { error?: Problem };
      const error = body.error ?? body;
      throw new ApiError(
        res.status,
        error.code ?? `HTTP_${res.status}`,
        error.message ?? res.statusText,
      );
    }
    return json as T;
  };
