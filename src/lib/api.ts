const rawBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || "";

export const API_BASE_URL = rawBase.replace(/\/+$/, "");

export function apiUrl(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path) || path.startsWith("blob:") || path.startsWith("data:")) {
    return path;
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export async function parseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const ct = res.headers.get("content-type") || "";
  const text = await res.text();
  if (!ct.includes("application/json")) {
    if (res.status === 405 || text.trimStart().startsWith("<")) {
      throw new Error(
        "Backend API is not connected (HTTP " +
          res.status +
          "). Deploy the backend server (Docker/Cloud Run/Railway/Render) and set VITE_API_BASE_URL in your GitHub repository Variables, then re-run the Pages workflow."
      );
    }
    throw new Error(fallbackError);
  }
  const data = JSON.parse(text) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || fallbackError);
  }
  return data;
}
