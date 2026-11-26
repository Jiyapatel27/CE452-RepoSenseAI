"""Accounts, and which repositories each account owns."""

from __future__ import annotations

import logging
import sqlite3
from dataclasses import dataclass

from app.core.exceptions import EmailAlreadyRegisteredError
from app.db.database import connect, utc_now

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class User:
    id: int
    email: str
    display_name: str
    created_at: str


def _row_to_user(row: sqlite3.Row) -> User:
    return User(
        id=row["id"],
        email=row["email"],
        display_name=row["display_name"],
        created_at=row["created_at"],
    )


def create_user(email: str, password_hash: str, display_name: str = "") -> User:
    """Insert an account. Raises if the email is taken."""
    now = utc_now()
    with connect() as connection:
        try:
            cursor = connection.execute(
                "INSERT INTO users (email, display_name, password_hash, created_at)"
                " VALUES (?, ?, ?, ?)",
                (email, display_name or email.split("@")[0], password_hash, now),
            )
        except sqlite3.IntegrityError as exc:
            raise EmailAlreadyRegisteredError(
                "An account with that email already exists.",
                detail="Sign in instead, or use a different address.",
            ) from exc

        user_id = int(cursor.lastrowid)
        row = connection.execute(
            "SELECT * FROM users WHERE id = ?", (user_id,)
        ).fetchone()

    logger.info("Created account %s (id=%s)", email, user_id)
    return _row_to_user(row)


def get_by_email(email: str) -> tuple[User, str] | None:
    """Return the account and its password hash, or None."""
    with connect(readonly=True) as connection:
        row = connection.execute(
            "SELECT * FROM users WHERE email = ?", (email,)
        ).fetchone()
    return (_row_to_user(row), row["password_hash"]) if row else None


def get_by_id(user_id: int) -> User | None:
    with connect(readonly=True) as connection:
        row = connection.execute(
            "SELECT * FROM users WHERE id = ?", (user_id,)
        ).fetchone()
    return _row_to_user(row) if row else None


def count_users() -> int:
    with connect(readonly=True) as connection:
        return int(connection.execute("SELECT COUNT(*) FROM users").fetchone()[0])


# --------------------------------------------------------------- ownership


def link_repository(user_id: int, repository_id: str) -> None:
    """Record that this user has imported this repository.

    INSERT OR IGNORE: re-importing a repository you already own is a refresh,
    not an error.
    """
    with connect() as connection:
        connection.execute(
            "INSERT OR IGNORE INTO user_repositories (user_id, repository_id,"
            " imported_at) VALUES (?, ?, ?)",
            (user_id, repository_id, utc_now()),
        )


def owned_repository_ids(user_id: int) -> set[str]:
    with connect(readonly=True) as connection:
        rows = connection.execute(
            "SELECT repository_id FROM user_repositories WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    return {row["repository_id"] for row in rows}


def owns_repository(user_id: int, repository_id: str) -> bool:
    with connect(readonly=True) as connection:
        row = connection.execute(
            "SELECT 1 FROM user_repositories WHERE user_id = ? AND repository_id = ?",
            (user_id, repository_id),
        ).fetchone()
    return row is not None


def claim_orphans(user_id: int) -> dict[str, int]:
    """Give the first account everything that pre-dates accounts.

    This project ran without sign-in for a while, so there are repositories,
    conversations and scans with no owner. Dropping them would throw away real
    work; leaving them unowned would make them invisible forever. The first
    account to be created adopts them, and later accounts start empty.

    Idempotent, and only ever acts on rows that have no owner at all.
    """
    with connect() as connection:
        existing = connection.execute(
            "SELECT repository_id FROM repositories WHERE repository_id NOT IN"
            " (SELECT repository_id FROM user_repositories)"
        ).fetchall()
        now = utc_now()
        connection.executemany(
            "INSERT OR IGNORE INTO user_repositories (user_id, repository_id,"
            " imported_at) VALUES (?, ?, ?)",
            [(user_id, row["repository_id"], now) for row in existing],
        )
        conversations = connection.execute(
            "UPDATE conversations SET user_id = ? WHERE user_id IS NULL",
            (user_id,),
        ).rowcount

    claimed = {"repositories": len(existing), "conversations": conversations}
    if any(claimed.values()):
        logger.info("Account %s claimed pre-existing data: %s", user_id, claimed)
    return claimed
