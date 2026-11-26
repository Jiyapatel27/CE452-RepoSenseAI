"""Shared FastAPI dependencies for authentication and ownership."""

from __future__ import annotations

from fastapi import Depends, Header
from starlette.concurrency import run_in_threadpool

from app.core.exceptions import InvalidTokenError, RepositoryNotFoundError
from app.db import users as users_db
from app.services.auth_service import decode_access_token


async def current_user(
    authorization: str | None = Header(default=None),
) -> users_db.User:
    """Resolve `Authorization: Bearer <token>` to an account.

    Raises 401 rather than returning None: every route that depends on this
    needs a user, and an endpoint that silently continues without one is how
    data leaks between accounts.
    """
    if not authorization or not authorization.lower().startswith("bearer "):
        raise InvalidTokenError(
            "You are not signed in.", detail="Sign in to use this."
        )

    payload = decode_access_token(authorization.split(" ", 1)[1].strip())
    try:
        user_id = int(payload.get("sub", ""))
    except (TypeError, ValueError) as exc:
        raise InvalidTokenError("That sign-in token is not valid.") from exc

    user = await run_in_threadpool(users_db.get_by_id, user_id)
    if user is None:
        # A valid signature for a deleted account.
        raise InvalidTokenError(
            "That account no longer exists.", detail="Sign in again."
        )
    return user


async def require_repository(
    repository_id: str,
    user: users_db.User = Depends(current_user),
) -> str:
    """Confirm the signed-in user imported this repository.

    Answers 404, not 403. Saying "you may not see this" would confirm that a
    repository id exists in someone else's account; from outside, not yours
    and not there should look the same.
    """
    owned = await run_in_threadpool(users_db.owns_repository, user.id, repository_id)
    if not owned:
        raise RepositoryNotFoundError(
            f"No analysed repository with id '{repository_id}'.",
            detail="Import it from Projects first.",
        )
    return repository_id
