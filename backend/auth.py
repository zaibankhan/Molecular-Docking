from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from fastapi import Depends, Header, HTTPException

from .settings import Settings
from .supabase_client import SupabaseRest


@dataclass
class AuthUser:
    id: str
    email: Optional[str] = None
    role: str = "authenticated"


class AuthManager:
    def __init__(self, settings: Settings, supabase: SupabaseRest):
        self.settings = settings
        self.supabase = supabase

    def _local_user(self) -> AuthUser:
        return AuthUser(id="local-dev-user", email="local@example.com", role="local")

    async def current_user(self, authorization: Optional[str] = Header(default=None)) -> AuthUser:
        token = None
        if authorization:
            parts = authorization.split(" ", 1)
            if len(parts) == 2 and parts[0].lower() == "bearer":
                token = parts[1].strip()

        if token and self.supabase.enabled:
            user = self.supabase.get_user_from_jwt(token)
            if user:
                return AuthUser(id=str(user["id"]), email=user.get("email"), role="authenticated")
            raise HTTPException(status_code=401, detail="Invalid or expired authentication token.")

        if self.settings.require_auth:
            if not self.supabase.enabled:
                raise HTTPException(
                    status_code=503,
                    detail="Authentication is required but Supabase is not configured.",
                )
            raise HTTPException(status_code=401, detail="Authentication required.")

        if token and not self.supabase.enabled:
            # Development-only fallback: accept bearer token as an opaque local user id.
            safe = "".join(ch for ch in token if ch.isalnum() or ch in "-_")[:64] or "local-dev-user"
            return AuthUser(id=f"local-{safe}", email=None, role="local-token")

        if self.settings.auth_optional or not self.supabase.enabled:
            return self._local_user()

        raise HTTPException(status_code=401, detail="Authentication required.")


def get_auth_manager(app) -> AuthManager:
    return app.state.auth_manager
