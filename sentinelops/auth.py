"""Accounts and sessions for a hosted demo.

Passwords are stored as salted scrypt hashes. A session is a random bearer token that the server
keeps only as a SHA-256 hash, so a leaked database holds no usable token and signing out revokes.
"""

import hashlib
import hmac
import secrets
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

SESSION_DAYS = 30
SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(pattern=r"^[A-Za-z0-9_.-]{3,32}$")
    password: str = Field(min_length=8, max_length=128)


class Taken(Exception):
    pass


def _hash(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, **SCRYPT)


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Accounts:
    def __init__(self, path: str | Path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.path = str(path)
        with closing(self._connect()) as db, db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, "
                "username TEXT NOT NULL UNIQUE COLLATE NOCASE, salt BLOB NOT NULL, hash BLOB NOT NULL)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, "
                "user_id TEXT NOT NULL, expires TEXT NOT NULL)"
            )

    def _connect(self) -> sqlite3.Connection:
        return sqlite3.connect(self.path)

    def create(self, credentials: Credentials) -> str:
        """The new user's id. The id, never the name, names their database file."""
        user_id, salt = f"u-{uuid4().hex}", secrets.token_bytes(16)
        try:
            with closing(self._connect()) as db, db:
                db.execute(
                    "INSERT INTO users VALUES (?, ?, ?, ?)",
                    (user_id, credentials.username, salt, _hash(credentials.password, salt)),
                )
        except sqlite3.IntegrityError:
            raise Taken("that username is taken") from None
        return user_id

    def check(self, credentials: Credentials) -> tuple[str, str] | None:
        """(id, username as registered) when the password matches."""
        with closing(self._connect()) as db:
            row = db.execute(
                "SELECT id, username, salt, hash FROM users WHERE username = ?", (credentials.username,)
            ).fetchone()
        # An unknown name still pays for one hash, so timing does not reveal which names exist.
        user_id, name, salt, stored = row or ("", "", b"\0" * 16, b"\0" * SCRYPT["dklen"])
        ok = hmac.compare_digest(_hash(credentials.password, salt), stored)
        return (user_id, name) if ok and row else None

    def open_session(self, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        expires = (datetime.now(UTC) + timedelta(days=SESSION_DAYS)).isoformat()
        with closing(self._connect()) as db, db:
            db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (_digest(token), user_id, expires))
        return token

    def user_for(self, token: str) -> tuple[str, str] | None:
        with closing(self._connect()) as db:
            return db.execute(
                "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token_hash = ? AND s.expires > ?",
                (_digest(token), datetime.now(UTC).isoformat()),
            ).fetchone()

    def close_session(self, token: str) -> None:
        with closing(self._connect()) as db, db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (_digest(token),))
