export function getApiBaseUrl() {
  const url = process.env.NEXT_PUBLIC_API_URL?.trim();
  // Empty or /api means same-origin routing through Vercel Services.
  if (!url || url === "/api") return "";
  // Validate without invoking the WHATWG URL parser during Next.js prerender.
  if (!/^https?:\/\/[^\s/?#]+(?:[/?#]|$)/i.test(url)) {
    throw new ApiError(
      "Backend API URL is invalid. Leave NEXT_PUBLIC_API_URL empty for same-origin routing, or provide a full HTTP(S) URL.",
      0,
      "configuration"
    );
  }
  return url.replace(/\/$/, "");
}

export type ApiJob = {
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | string;
  error?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  out_dir?: string | null;
  has_results?: boolean;
};

export class ApiError extends Error {
  status: number;
  detail?: unknown;
  constructor(message: string, status: number, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function getSupabaseConfigurationMessage() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const missing = [
    !url && "NEXT_PUBLIC_SUPABASE_URL",
    !key && "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  ].filter(Boolean);
  if (missing.length) {
    return `Supabase Auth is not configured. Set ${missing.join(" and ")} in the frontend environment.`;
  }
  if (!/^https?:\/\/[^\s/?#]+(?:[/?#]|$)/i.test(url!)) {
    return "NEXT_PUBLIC_SUPABASE_URL must be a valid HTTP(S) URL for the new MolDock Supabase project.";
  }
  return null;
}

export function getApiConfigurationMessage() {
  const url = process.env.NEXT_PUBLIC_API_URL?.trim();
  // An empty API URL means same-origin routing through Vercel Services.\n  if (!url) return null;
  try {
    getApiBaseUrl();
    return null;
  } catch {
    return "Backend API URL is invalid. Leave NEXT_PUBLIC_API_URL empty for same-origin routing, or provide a full HTTP(S) URL.";
  }
}

async function parseResponse(res: Response) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

function extractErrorMessage(data: unknown, status: number): string {
  if (typeof data === "object" && data && "detail" in data) {
    const detail = (data as { detail?: unknown }).detail;
    if (typeof detail === "string") return detail;
  }
  if (typeof data === "string" && data.trim()) return data;
  return `Request failed (${status})`;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(`${getApiBaseUrl()}${path}`, { ...init, headers, cache: "no-store" });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "The backend API is unavailable. Check that it is running and NEXT_PUBLIC_API_URL points to it.",
      0,
      "backend_unavailable"
    );
  }
  const data = await parseResponse(res);
  if (!res.ok) {
    const message = res.status === 401 || res.status === 403
      ? "Authentication failed. Sign in again or check the account's backend access."
      : extractErrorMessage(data, res.status);
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

export type DockingResultsResponse = {
  job: ApiJob;
  results: Record<string, unknown>;
  downloads: Record<string, string>;
};

export async function getHealth() {
  return apiFetch<{ status: string; service: string; supabase_configured: boolean; auth_required: boolean }>("/api/health");
}

export async function submitDocking(formData: FormData, token?: string | null) {
  return apiFetch<{ job: ApiJob }>("/api/docking/submit", { method: "POST", body: formData }, token);
}
export async function getDockingStatus(jobId: string, token?: string | null) {
  return apiFetch<{ job: ApiJob }>(`/api/docking/status/${encodeURIComponent(jobId)}`, {}, token);
}
export async function getDockingResults(jobId: string, token?: string | null) {
  return apiFetch<DockingResultsResponse>(`/api/docking/results/${encodeURIComponent(jobId)}`, {}, token);
}
export async function getDockingHistory(token?: string | null, limit = 100) {
  return apiFetch<{ jobs: ApiJob[] }>(`/api/docking/history?limit=${limit}`, {}, token);
}
export async function runBlast(formData: FormData, token?: string | null) {
  return apiFetch<Record<string, unknown>>("/api/blast", { method: "POST", body: formData }, token);
}
export async function runMsa(formData: FormData, token?: string | null) {
  return apiFetch<Record<string, unknown>>("/api/msa", { method: "POST", body: formData }, token);
}
export function downloadUrl(path: string) {
  const base = new URL(getApiBaseUrl() || window.location.origin);
  const url = new URL(path, base);
  if (url.origin !== base.origin) {
    throw new ApiError("Refused a download URL outside the configured backend.", 0, "unsafe_download_url");
  }
  return url.toString();
}

export async function fetchApiText(path: string, token?: string | null) {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(downloadUrl(path), { headers, cache: "no-store" });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "The backend API is unavailable. Check that it is running and NEXT_PUBLIC_API_URL points to it.",
      0,
      "backend_unavailable"
    );
  }
  if (!res.ok) {
    const data = await parseResponse(res);
    const message = res.status === 401 || res.status === 403
      ? "Authentication failed. Sign in again or check the account's backend access."
      : extractErrorMessage(data, res.status);
    throw new ApiError(message, res.status, data);
  }
  return res.text();
}

export async function downloadJobFile(path: string, filename: string, token?: string | null) {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(downloadUrl(path), { headers, cache: "no-store" });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "The backend API is unavailable. Check that it is running and NEXT_PUBLIC_API_URL points to it.",
      0,
      "backend_unavailable"
    );
  }
  if (!res.ok) {
    const data = await parseResponse(res);
    const message = res.status === 401 || res.status === 403
      ? "Authentication failed. Sign in again or check the account's backend access."
      : extractErrorMessage(data, res.status);
    throw new ApiError(message, res.status, data);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}


export type SwissModelStructure = {
  id: string;
  provider: string;
  template: string | null;
  from: number | string | null;
  to: number | string | null;
  sequence_identity: number | string | null;
  sequence_similarity: number | string | null;
  coverage: number | string | null;
  qmean: number | string | null;
  created_date: string | null;
  method: string | null;
  resolution: number | string | null;
  coordinates_url: string;
};

export type SwissModelRepositoryResponse = {
  accession: string;
  entry_url: string;
  count: number;
  structures: SwissModelStructure[];
  message: string;
};

export async function searchSwissModelRepository(accession: string, token?: string | null) {
  return apiFetch<SwissModelRepositoryResponse>(
    `/api/swissmodel/repository/${encodeURIComponent(accession.trim().toUpperCase())}`,
    {},
    token
  );
}

export async function downloadSwissModelPdb(coordinatesUrl: string, token?: string | null) {
  const url = new URL(`${getApiBaseUrl()}/api/swissmodel/download`, window.location.origin);
  url.searchParams.set("url", coordinatesUrl);
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url.toString(), { headers, cache: "no-store" });
  if (!response.ok) {
    const data = await parseResponse(response);
    throw new ApiError(extractErrorMessage(data, response.status), response.status, data);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = "swissmodel-receptor.pdb";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}


export async function resolveLigandName(name: string, token?: string | null) {
  return apiFetch<{ smiles: string; name: string; properties?: { cid?: number; formula?: string; molecular_weight?: number; iupac_name?: string } }>(
    `/api/docking/resolve-ligand?name=${encodeURIComponent(name.trim())}`,
    {},
    token
  );
}
