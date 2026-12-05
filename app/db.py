"""SQLite 저장소. 요청마다 연결을 새로 열고 닫는다."""

import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DEFAULT_PATH = Path(__file__).resolve().parent.parent / "data" / "meetup.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS meetups (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    admin_token  TEXT NOT NULL,
    phase        TEXT NOT NULL DEFAULT 'collect',  -- collect | vote | done
    final_date   TEXT,
    final_place  TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS participants (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    meetup_id  TEXT NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    token      TEXT NOT NULL,
    submitted  INTEGER NOT NULL DEFAULT 0,
    voted      INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (meetup_id, name)
);

-- 참가자가 가능한 날짜 (+ 선택적인 시간 메모)
CREATE TABLE IF NOT EXISTS availability (
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date           TEXT NOT NULL,
    time_note      TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (participant_id, date)
);

-- 날짜별로 참가자가 올린 장소 후보
CREATE TABLE IF NOT EXISTS proposals (
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date           TEXT NOT NULL,
    place          TEXT NOT NULL,
    PRIMARY KEY (participant_id, date, place)
);

-- (날짜, 장소) 후보에 대한 투표. 한 사람이 여러 후보에 투표할 수 있다.
CREATE TABLE IF NOT EXISTS votes (
    participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    date           TEXT NOT NULL,
    place          TEXT NOT NULL,
    PRIMARY KEY (participant_id, date, place)
);
"""


def db_path() -> Path:
    return Path(os.environ.get("DATABASE_PATH", DEFAULT_PATH))


def init_db() -> None:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        conn.executescript(SCHEMA)


@contextmanager
def connect():
    conn = sqlite3.connect(db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
