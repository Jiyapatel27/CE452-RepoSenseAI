"""Step 15 check: accounts and per-account data isolation.

The checks that matter most here are negative ones. It is easy to confirm
that a signed-in user can read their own data; the whole point of this step
is that nobody else can, and that an unauthenticated request gets nothing.

Needs the backend running. From `backend/`:
    python scripts/check_step15.py
"""

from __future__ import annotations

import sys
import time
import urllib.error
import urllib.request
import json
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

API = "http://localhost:8080"
FAILURES: list[str] = []


def ok(label: str, condition: bool, note: str = "") -> None:
    print(f"{'PASS ' if condition else 'FAIL '} {label}{f': {note}' if note else ''}")
    if not condition:
        FAILURES.append(label)


def call(method: str, path: str, body=None, token: str | None = None):
    """Return (status, parsed_json_or_text)."""
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(API + path, data=data, method=method)
    request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            raw = response.read().decode()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, raw


def main() -> int:
    print("=" * 62)
    print("Step 15: accounts and isolation")
    print("=" * 62)

    status, _ = call("GET", "/health")
    if status != 200:
        print("Backend is not running on :8080 - start it first.")
        return 1

    # ------------------------------------------------- unauthenticated
    print("\n-- without a token")
    for path in (
        "/api/repository/status",
        "/api/security/status",
        "/api/conversations",
        "/api/analytics/overview",
        "/api/vectorstore/info",
    ):
        code, _ = call("GET", path)
        ok(f"{path} is refused", code == 401, str(code))

    code, health = call("GET", "/health")
    ok(
        "/health stays public so the sign-in page can report an outage",
        code == 200,
    )
    ok(
        "/health does not name anyone's repositories",
        health["qdrant"]["repositories"] == {},
        str(health["qdrant"]["repositories"])[:40],
    )

    # ------------------------------------------------------- registration
    print("\n-- registration")
    stamp = int(time.time())
    first = f"first-{stamp}@example.test"
    second = f"second-{stamp}@example.test"

    code, weak = call(
        "POST", "/api/auth/register", {"email": first, "password": "short"}
    )
    ok("a short password is rejected", code == 400, str(code))

    code, bad = call(
        "POST", "/api/auth/register", {"email": "nonsense", "password": "a-long-password"}
    )
    ok("a malformed email is rejected", code == 400, str(code))

    code, one = call(
        "POST", "/api/auth/register", {"email": first, "password": "a-long-password"}
    )
    ok("an account is created", code == 201, str(code))
    token_one = one["token"]
    ok("registration returns a token", bool(token_one))
    ok("the password is never echoed back", "password" not in json.dumps(one))

    code, _ = call(
        "POST", "/api/auth/register", {"email": first, "password": "a-long-password"}
    )
    ok("the same email cannot register twice", code == 409, str(code))

    # ------------------------------------------------------------- login
    print("\n-- sign in")
    code, _ = call("POST", "/api/auth/login", {"email": first, "password": "wrong"})
    ok("a wrong password is refused", code == 401, str(code))

    code, unknown = call(
        "POST", "/api/auth/login", {"email": "nobody@example.test", "password": "x" * 12}
    )
    ok("an unknown email is refused", code == 401, str(code))
    ok(
        "the error does not reveal whether the email exists",
        unknown.get("message") == "Email or password is incorrect.",
        str(unknown.get("message")),
    )

    code, session = call(
        "POST", "/api/auth/login", {"email": first, "password": "a-long-password"}
    )
    ok("correct credentials sign in", code == 200, str(code))
    token_one = session["token"]

    code, me = call("GET", "/api/auth/me", token=token_one)
    ok("/api/auth/me identifies the account", me.get("email") == first, str(me))

    code, _ = call("GET", "/api/auth/me", token="not-a-real-token")
    ok("a forged token is refused", code == 401, str(code))

    # ----------------------------------------------------------- isolation
    print("\n-- isolation between accounts")
    code, mine = call("GET", "/api/repository/status", token=token_one)
    ok("the first account can list its repositories", code == 200, str(code))
    owned = [r["repository_id"] for r in mine["repositories"]]
    print(f"       (first account owns {len(owned)} repositories)")

    code, two = call(
        "POST", "/api/auth/register", {"email": second, "password": "a-long-password"}
    )
    token_two = two["token"]
    ok("a second account is created", code == 201, str(code))
    ok(
        "the second account claims nothing",
        not any(two["claimed"].values()),
        str(two["claimed"]),
    )

    code, theirs = call("GET", "/api/repository/status", token=token_two)
    ok("a new account starts with no repositories", theirs["count"] == 0, str(theirs["count"]))

    code, chats = call("GET", "/api/conversations", token=token_two)
    ok("a new account starts with no conversations", chats["count"] == 0, str(chats["count"]))

    if owned:
        target = owned[0]
        for method, path, body in (
            ("GET", f"/api/repository/files?repository_id={target}&limit=1", None),
            ("GET", f"/api/repository/chunks?repository_id={target}&limit=1", None),
            ("GET", f"/api/security/latest?repository_id={target}", None),
            ("GET", f"/api/security/history?repository_id={target}", None),
        ):
            code, _ = call(method, path, body, token=token_two)
            ok(
                f"account 2 cannot read {path.split('?')[0]}",
                code == 404,
                str(code),
            )

        code, _ = call(
            "POST", "/api/security/scan", {"repository_id": target}, token=token_two
        )
        ok("account 2 cannot scan account 1's repository", code == 404, str(code))

        code, _ = call(
            "POST",
            "/api/generate/readme",
            {"repository_id": target},
            token=token_two,
        )
        ok("account 2 cannot generate a README from it", code == 404, str(code))

        code, _ = call(
            "POST",
            "/api/chat",
            {"repository_id": target, "question": "what is this?"},
            token=token_two,
        )
        ok("account 2 cannot chat about it", code == 404, str(code))

        # Search bypasses chat entirely, so it needs its own check - the first
        # run of this suite only covered chat and left search wide open.
        code, _ = call(
            "POST",
            "/api/search",
            {"repository_id": target, "query": "database"},
            token=token_two,
        )
        ok("account 2 cannot search it", code == 404, str(code))

        code, _ = call(
            "POST",
            "/api/repository/index",
            {"repository_id": target},
            token=token_two,
        )
        ok("account 2 cannot re-index it", code == 404, str(code))

        code, _ = call(
            "GET", f"/api/repository/files?repository_id={target}&limit=1", token=token_one
        )
        ok("account 1 still can, so the guard is not blanket-denying", code == 200, str(code))

    cleanup(first, second)

    print("\n" + "=" * 62)
    if FAILURES:
        print(f"{len(FAILURES)} FAILED: {FAILURES}")
        return 1
    print("All Step 15 account checks passed.")
    return 0


def cleanup(*emails: str) -> None:
    """Delete the accounts this run created.

    Necessary, not tidiness. Registering the first account claims every
    repository that has no owner yet - so a test run that left its accounts
    behind would permanently take ownership of the real user's data, and
    their own sign-up would then start empty.
    """
    from app.db.database import connect

    with connect() as connection:
        placeholders = ",".join("?" * len(emails))
        ids = [
            row["id"]
            for row in connection.execute(
                f"SELECT id FROM users WHERE email IN ({placeholders})", emails
            )
        ]
        if not ids:
            return
        marks = ",".join("?" * len(ids))
        connection.execute(
            f"UPDATE conversations SET user_id = NULL WHERE user_id IN ({marks})", ids
        )
        connection.execute(
            f"DELETE FROM user_repositories WHERE user_id IN ({marks})", ids
        )
        connection.execute(f"DELETE FROM users WHERE id IN ({marks})", ids)

    print(f"\n(cleaned up {len(ids)} test account(s) so real data stays claimable)")


if __name__ == "__main__":
    sys.exit(main())
