import type { ErrorResponse } from "@gaph-browser/contracts/api";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function getApi<T>(path: string, signal?: AbortSignal): Promise<T> {
  const options: RequestInit = {
    headers: { Accept: "application/json" },
  };
  if (signal !== undefined) options.signal = signal;

  const response = await fetch(`${API_BASE}${path}`, options);
  if (!response.ok) {
    let payload: ErrorResponse | null = null;
    try {
      payload = (await response.json()) as ErrorResponse;
    } catch {
      // Preserve the HTTP status when an intermediary returns a non-JSON body.
    }
    throw new ApiError(
      payload?.error.code ?? "request_failed",
      payload?.error.message ?? `Request failed with HTTP ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as T;
}
