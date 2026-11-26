"""Sign up, sign in, and who am I."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends
from starlette.concurrency import run_in_threadpool

from app.api.deps import current_user
from app.core.exceptions import InvalidCredentialsError
from app.db import users as users_db
from app.models.schemas import AuthResponse, LoginRequest, RegisterRequest, UserResponse
from app.services import auth_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _to_response(user: users_db.User) -> UserResponse:
    return UserResponse(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        created_at=user.created_at,
    )


@router.post("/register", response_model=AuthResponse, status_code=201)
async def register(request: RegisterRequest) -> AuthResponse:
    """Create an account and sign straight in."""
    email = auth_service.normalise_email(request.email)
    auth_service.validate_password(request.password)

    password_hash = await run_in_threadpool(auth_service.hash_password, request.password)
    user = await run_in_threadpool(
        users_db.create_user, email, password_hash, request.display_name.strip()
    )

    # The first account adopts everything that pre-dates sign-in, so the
    # repositories already indexed do not become unreachable.
    claimed = await run_in_threadpool(users_db.claim_orphans, user.id)

    return AuthResponse(
        token=auth_service.create_access_token(user.id, user.email),
        user=_to_response(user),
        claimed=claimed,
    )


@router.post("/login", response_model=AuthResponse)
async def login(request: LoginRequest) -> AuthResponse:
    """Exchange email and password for a token."""
    email = auth_service.normalise_email(request.email)
    found = await run_in_threadpool(users_db.get_by_email, email)

    if found is None:
        # Hash anyway. Returning immediately for an unknown email makes that
        # case measurably faster than a wrong password, which turns the login
        # form into a way to discover which emails have accounts.
        await run_in_threadpool(auth_service.hash_password, request.password)
        raise InvalidCredentialsError(
            "Email or password is incorrect.",
            detail="Check both, or create an account.",
        )

    user, password_hash = found
    ok = await run_in_threadpool(
        auth_service.verify_password, request.password, password_hash
    )
    if not ok:
        raise InvalidCredentialsError(
            "Email or password is incorrect.",
            detail="Check both, or create an account.",
        )

    logger.info("Signed in: %s", user.email)
    return AuthResponse(
        token=auth_service.create_access_token(user.id, user.email),
        user=_to_response(user),
        claimed={},
    )


@router.get("/me", response_model=UserResponse)
async def me(user: users_db.User = Depends(current_user)) -> UserResponse:
    """Who the current token belongs to - used to restore a session."""
    return _to_response(user)
