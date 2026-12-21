from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Optional
from urllib import error, parse, request

from .settings import Settings


class SupabaseRest:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.enabled = settings.supabase_configured

    def _headers(self, profile: str = "public", prefer: str = "") -> dict[str, str]:
        headers = {
            "apikey": self.settings.supabase_service_role_key,
            "Authorization": f"Bearer {self.settings.supabase_service_role_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Accept-Profile": profile,
            "Content-Profile": profile,
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    def _request(self, method: str, url: str, *, headers: dict[str, str], body: bytes | None = None,
                 timeout: float = 30.0) -> tuple[int, str]:
        req = request.Request(url, data=body, headers=headers, method=method)
        try:
            with request.urlopen(req, timeout=timeout) as resp:  # noqa: S310
                return resp.status, resp.read().decode("utf-8", errors="replace")
        except error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            return exc.code, detail

    def _request_bytes(self, url: str) -> tuple[int, bytes]:
        req = request.Request(url, headers={
            "apikey": self.settings.supabase_service_role_key,
            "Authorization": f"Bearer {self.settings.supabase_service_role_key}",
        }, method="GET")
        try:
            with request.urlopen(req, timeout=120.0) as response:  # noqa: S310
                return response.status, response.read()
        except error.HTTPError as exc:
            return exc.code, exc.read()

    def insert(self, table: str, row: dict[str, Any]) -> tuple[bool, str]:
        if not self.enabled:
            return False, "supabase not configured"
        url = f"{self.settings.supabase_url}/rest/v1/{table}"
        body = json.dumps(row).encode("utf-8")
        status, text = self._request(
            "POST", url, headers=self._headers(prefer="return=minimal"), body=body
        )
        return (200 <= status < 300), text

    def upsert(self, table: str, row: dict[str, Any], on_conflict: str) -> tuple[bool, str]:
        if not self.enabled:
            return False, "supabase not configured"
        url = f"{self.settings.supabase_url}/rest/v1/{table}?on_conflict={on_conflict}"
        body = json.dumps(row).encode("utf-8")
        status, text = self._request(
            "POST",
            url,
            headers=self._headers(prefer="resolution=merge-duplicates,return=minimal"),
            body=body,
        )
        return (200 <= status < 300), text

    def table_request(
        self,
        method: str,
        table: str,
        *,
        filters: dict[str, str] | None = None,
        query: dict[str, str] | None = None,
        row: dict[str, Any] | None = None,
        prefer: str = "return=representation",
    ) -> list[dict[str, Any]]:
        if not self.enabled:
            raise RuntimeError("Supabase is not configured.")
        params = dict(query or {})
        params.update(filters or {})
        suffix = f"?{parse.urlencode(params)}" if params else ""
        url = f"{self.settings.supabase_url}/rest/v1/{table}{suffix}"
        body = json.dumps(row).encode("utf-8") if row is not None else None
        status, text = self._request(
            method,
            url,
            headers=self._headers(prefer=prefer),
            body=body,
        )
        if not 200 <= status < 300:
            raise RuntimeError(f"Supabase {method} {table} failed ({status}): {text[:1000]}")
        if not text:
            return []
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"Supabase {method} {table} returned invalid JSON.") from exc
        if not isinstance(data, list):
            raise RuntimeError(f"Supabase {method} {table} returned an unexpected response.")
        return data

    def rpc(self, function: str, params: dict[str, Any]) -> list[dict[str, Any]]:
        if not self.enabled:
            raise RuntimeError("Supabase is not configured.")
        url = f"{self.settings.supabase_url}/rest/v1/rpc/{parse.quote(function)}"
        status, text = self._request("POST", url, headers=self._headers(), body=json.dumps(params).encode())
        if not 200 <= status < 300:
            raise RuntimeError(f"Supabase RPC {function} failed ({status}): {text[:1000]}")
        data = json.loads(text) if text else []
        if isinstance(data, bool):
            return [{"value": data}]
        if isinstance(data, dict):
            return [data]
        if not isinstance(data, list):
            raise RuntimeError(f"Supabase RPC {function} returned an unexpected response.")
        return data

    def get_user_from_jwt(self, token: str) -> Optional[dict[str, Any]]:
        if not self.enabled or not token:
            return None
        url = f"{self.settings.supabase_url}/auth/v1/user"
        headers = {
            "apikey": self.settings.supabase_service_role_key,
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
        }
        status, text = self._request("GET", url, headers=headers)
        if status != 200:
            return None
        try:
            data = json.loads(text)
        except Exception:
            return None
        if isinstance(data, dict) and data.get("id"):
            return data
        return None

    def upload_file(self, storage_path: str, local_path: Path, content_type: str = "application/octet-stream") -> tuple[bool, str]:
        return self.upload_bytes(storage_path, local_path.read_bytes(), content_type)

    def upload_bytes(self, storage_path: str, body: bytes, content_type: str = "application/octet-stream") -> tuple[bool, str]:
        if not self.enabled:
            return False, "supabase not configured"
        bucket = self.settings.supabase_storage_bucket
        url = f"{self.settings.supabase_url}/storage/v1/object/{parse.quote(bucket)}/{parse.quote(storage_path.lstrip('/'), safe='/')}"
        headers = {
            "apikey": self.settings.supabase_service_role_key,
            "Authorization": f"Bearer {self.settings.supabase_service_role_key}",
            "Content-Type": content_type,
            "x-upsert": "true",
        }
        status, text = self._request("POST", url, headers=headers, body=body, timeout=120.0)
        if 200 <= status < 300:
            return True, storage_path
        # Try PUT for existing-object overwrite compatibility.
        status, text = self._request("PUT", url, headers=headers, body=body, timeout=120.0)
        return (200 <= status < 300), text or storage_path

    def download_file(self, storage_path: str) -> bytes:
        if not self.enabled:
            raise RuntimeError("Supabase is not configured.")
        bucket = parse.quote(self.settings.supabase_storage_bucket)
        path = parse.quote(storage_path.lstrip("/"), safe="/")
        status, text = self._request_bytes(
            f"{self.settings.supabase_url}/storage/v1/object/{bucket}/{path}"
        )
        if not 200 <= status < 300:
            raise RuntimeError(f"Supabase Storage download failed ({status}): {text[:500]!r}")
        return text
