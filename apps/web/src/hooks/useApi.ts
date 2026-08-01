import { useEffect, useState } from "react";

import { getApi } from "../api";

export type ApiState<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; data: T }
  | { status: "error"; error: Error };

export function useApi<T>(path: string | null): ApiState<T> {
  const [state, setState] = useState<ApiState<T>>(
    path === null ? { status: "idle" } : { status: "loading" },
  );

  useEffect(() => {
    if (path === null) {
      setState({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    setState({ status: "loading" });
    getApi<T>(path, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) {
          setState({ status: "success", data });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setState({
            status: "error",
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      },
    );
    return () => controller.abort();
  }, [path]);

  return state;
}
