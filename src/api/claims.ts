import { ApiError, apiRequest } from "@/api/client";
import type { QueueParams } from "@/lib/claims/queue-params";
import type { PickResult, QueueResult, ReassignResult } from "@/lib/claims/queue";
import type { RegisterInput, RegisterResult, StoredFile } from "@/lib/claims/intake";

export function listClaims(search: string, signal?: AbortSignal) {
  return apiRequest<QueueResult & { params: QueueParams }>(`/api/claims${search}`, { signal });
}

// Carries the form field a validation error belongs to, so the form can show it under that input.
export class FieldApiError extends ApiError {
  constructor(
    message: string,
    status: number,
    readonly field: string | null,
  ) {
    super(message, status);
  }
}

export async function registerClaim(input: RegisterInput): Promise<RegisterResult> {
  let res: Response;
  try {
    res = await fetch("/api/claims", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intent: "register", ...input }),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError("Couldn't reach the server. Check your connection and try again.", 0);
  }
  const data = (await res.json().catch(() => null)) as (RegisterResult & { error?: string; field?: string }) | null;
  if (!res.ok) throw new FieldApiError(data?.error ?? `Request failed (${res.status}).`, res.status, data?.field ?? null);
  return data as RegisterResult;
}

export function submitClaim(claimId: string) {
  return apiRequest<{ id: string; externalId: string; files: number; pages: number }>("/api/claims", { body: { intent: "submit", claimId } });
}

// XMLHttpRequest rather than fetch: fetch reports no upload progress.
export function uploadClaimFile(claimId: string, file: File, onProgress?: (fraction: number) => void): Promise<StoredFile> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/claims");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      const data = xhr.response as { files?: StoredFile[]; error?: string } | null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.files?.[0]) return resolve(data.files[0]);
      // Vercel answers an oversized body itself, without our JSON.
      if (xhr.status === 413 && !data?.error) return reject(new ApiError("This file is larger than the server accepts in one upload (4.5 MB).", 413));
      reject(new ApiError(data?.error ?? `Upload failed (${xhr.status}).`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("Couldn't reach the server. Check your connection and try again.", 0));
    const form = new FormData();
    form.set("claim", claimId);
    form.set("file", file, file.name);
    xhr.send(form);
  });
}

export function pickNextClaim() {
  return apiRequest<PickResult>("/api/claims/assign", { body: { action: "pick" } });
}

export function assignToMe(claimId: string) {
  return apiRequest<{ ok: true }>("/api/claims/assign", { body: { action: "claim", claimId } });
}

export function releaseClaim(claimId: string) {
  return apiRequest<{ ok: true }>("/api/claims/assign", { body: { action: "release", claimId } });
}

export function assignClaims(claimIds: string[], assigneeId: string | null) {
  return apiRequest<ReassignResult>("/api/claims/assign", { body: { action: "assign", claimIds, assigneeId } });
}

export function retryClaim(claimId: string) {
  return apiRequest<{ id: string; requeued: number }>(`/api/claims/${encodeURIComponent(claimId)}/retry`, { method: "POST" });
}
