"""Password hashing and JWT issuing.

Uses PBKDF2-HMAC-SHA256 from the standard library rather than bcrypt or argon2.
Those are better algorithms, but they are C extensions that have to be built or
downloaded, and this project already learned once that adding a dependency to
this virtualenv can break FastAPI's pins. PBKDF2 with a high iteration count is
a NIST-approved KDF and is entirely adequate here.

What matters more than the algorithm choice, and is done below:
  - every password gets its own random salt, so equal passwords hash differently
  - verification is constant-time, so timing cannot reveal a partial match
  - the stored string records its own cost, so the count can be raised later
    without invalidating existing accounts
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone

import jwt

from app.config import get_settings
from app.core.exceptions import InvalidTokenError, ValidationError

# OWASP's 2023 floor for PBKDF2-HMAC-SHA256. Costs ~0.2s per login here, which
# is the point: it is what makes an offline guess against a stolen database
# expensive.
PBKDF2_ITERATIONS = 600_000
SALT_BYTES = 16
ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    """Return `pbkdf2_sha256$<iterations>$<salt>$<hash>`."""
    salt = secrets.token_bytes(SALT_BYTES)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS
    )
    return "$".join(
        [
            "pbkdf2_sha256",
            str(PBKDF2_ITERATIONS),
            base64.b64encode(salt).decode("ascii"),
            base64.b64encode(digest).decode("ascii"),
        ]
    )


def verify_password(password: str, stored: str) -> bool:
    """Check a password against a stored hash, in constant time."""
    try:
        algorithm, iterations, salt_b64, digest_b64 = stored.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        candidate = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), salt, int(iterations)
        )
    except (ValueError, TypeError):
        # A malformed hash is a failed login, never a 500.
        return False
    return hmac.compare_digest(candidate, expected)


def create_access_token(user_id: int, email: str) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "email": email,
        "iat": now,
        "exp": now + timedelta(minutes=settings.jwt_expire_minutes),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=ALGORITHM)


def decode_access_token(token: str) -> dict:
    settings = get_settings()
    try:
        return jwt.decode(token, settings.jwt_secret, algorithms=[ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise InvalidTokenError(
            "Your session has expired.", detail="Sign in again."
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise InvalidTokenError(
            "That sign-in token is not valid.", detail="Sign in again."
        ) from exc


def validate_password(password: str) -> None:
    """Reject the passwords that make an account worthless.

    Deliberately short: a long rulebook pushes people towards 'Passw0rd!'.
    Length does more for safety than forced punctuation does.
    """
    if len(password) < 8:
        raise ValidationError(
            "Password must be at least 8 characters.",
            detail="Longer is better than more complicated.",
        )
    if len(password) > 200:
        raise ValidationError("Password must be under 200 characters.")


def normalise_email(email: str) -> str:
    """Emails are case-insensitive in practice; store one canonical form."""
    cleaned = (email or "").strip().lower()
    if "@" not in cleaned or "." not in cleaned.split("@")[-1] or len(cleaned) < 5:
        raise ValidationError("That does not look like an email address.")
    return cleaned
