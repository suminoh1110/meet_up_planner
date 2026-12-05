"""meet_up_planner 웹 서버.

흐름: 모임 만들기 → 참가자가 가능한 날짜와 날짜별 장소 후보 올리기(collect)
     → (날짜, 장소) 후보에 중복 투표(vote) → 모임장이 최종 결정(done)
"""

import hmac
import os
import re
import secrets
from contextlib import asynccontextmanager
from datetime import date as Date
from pathlib import Path
from typing import Annotated, Optional

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import db

STATIC_DIR = Path(__file__).resolve().parent / "static"

MAX_DATES = 60
MAX_PLACES_PER_DATE = 5
PHASES = ("collect", "vote", "done")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    yield


app = FastAPI(title="meet_up_planner", lifespan=lifespan)
cors_origins = [origin.strip() for origin in os.getenv(
    "CORS_ORIGINS", "https://suminoh1110.github.io"
).split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["Content-Type", "X-Participant-Token", "X-Admin-Token"],
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


# ---------- 입력 모델 ----------

def _clean(text: str) -> str:
    """앞뒤 공백을 지우고 연속 공백을 하나로 줄인다."""
    return re.sub(r"\s+", " ", text).strip()


def _check_date(value: str) -> str:
    try:
        parsed = Date.fromisoformat(value)
    except ValueError:
        raise ValueError("날짜는 YYYY-MM-DD 형식이어야 합니다")
    if parsed.isoformat() != value:
        raise ValueError("날짜는 YYYY-MM-DD 형식이어야 합니다")
    return value


class MeetupIn(BaseModel):
    title: str = Field(min_length=1, max_length=60)
    note: str = Field(default="", max_length=300)

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        v = _clean(v)
        if not v:
            raise ValueError("모임 이름을 입력하세요")
        return v


class JoinIn(BaseModel):
    name: str = Field(min_length=1, max_length=20)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = _clean(v)
        if not v:
            raise ValueError("이름을 입력하세요")
        return v


class EntryIn(BaseModel):
    date: str
    time_note: str = Field(default="", max_length=40)
    places: list[Annotated[str, Field(max_length=60)]] = Field(
        default_factory=list, max_length=MAX_PLACES_PER_DATE
    )

    @field_validator("date")
    @classmethod
    def _date(cls, v: str) -> str:
        return _check_date(v)

    @field_validator("time_note")
    @classmethod
    def _time(cls, v: str) -> str:
        return _clean(v)

    @field_validator("places")
    @classmethod
    def _places(cls, v: list[str]) -> list[str]:
        seen: list[str] = []
        for place in v:
            place = _clean(place)
            if place and place not in seen:
                seen.append(place)
        return seen


class MyEntriesIn(BaseModel):
    entries: list[EntryIn] = Field(max_length=MAX_DATES)

    @field_validator("entries")
    @classmethod
    def _unique_dates(cls, v: list[EntryIn]) -> list[EntryIn]:
        dates = [e.date for e in v]
        if len(dates) != len(set(dates)):
            raise ValueError("같은 날짜가 두 번 들어 있습니다")
        return v


class Choice(BaseModel):
    date: str
    place: str = Field(min_length=1, max_length=60)

    @field_validator("date")
    @classmethod
    def _date(cls, v: str) -> str:
        return _check_date(v)

    @field_validator("place")
    @classmethod
    def _place(cls, v: str) -> str:
        return _clean(v)


class MyVotesIn(BaseModel):
    votes: list[Choice] = Field(max_length=300)


class PhaseIn(BaseModel):
    phase: str

    @field_validator("phase")
    @classmethod
    def _phase(cls, v: str) -> str:
        if v not in ("collect", "vote"):
            raise ValueError("phase는 collect 또는 vote만 가능합니다")
        return v


# ---------- 공통 도우미 ----------

def _get_meetup(conn, meetup_id: str):
    row = conn.execute("SELECT * FROM meetups WHERE id = ?", (meetup_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "모임을 찾을 수 없습니다")
    return row


def _require_admin(meetup, token: Optional[str]) -> None:
    if not token or not hmac.compare_digest(meetup["admin_token"], token):
        raise HTTPException(403, "모임장만 할 수 있는 작업입니다")


def _find_participant(conn, meetup_id: str, token: Optional[str]):
    if not token:
        return None
    rows = conn.execute(
        "SELECT * FROM participants WHERE meetup_id = ?", (meetup_id,)
    ).fetchall()
    for row in rows:
        if hmac.compare_digest(row["token"], token):
            return row
    return None


def _require_participant(conn, meetup_id: str, token: Optional[str]):
    me = _find_participant(conn, meetup_id, token)
    if me is None:
        raise HTTPException(401, "먼저 이름을 등록하세요")
    return me


def _candidates(conn, meetup_id: str) -> set[tuple[str, str]]:
    rows = conn.execute(
        """SELECT DISTINCT p.date, p.place FROM proposals p
           JOIN participants pa ON pa.id = p.participant_id
           WHERE pa.meetup_id = ?""",
        (meetup_id,),
    ).fetchall()
    return {(r["date"], r["place"]) for r in rows}


# ---------- 페이지 ----------

@app.get("/", include_in_schema=False)
def home_page():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/m/{meetup_id}", include_in_schema=False)
def meetup_page(meetup_id: str):
    return FileResponse(STATIC_DIR / "meetup.html")


# ---------- API ----------

@app.post("/api/meetups", status_code=201)
def create_meetup(body: MeetupIn):
    meetup_id = secrets.token_urlsafe(6)
    admin_token = secrets.token_urlsafe(24)
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO meetups (id, title, note, admin_token) VALUES (?, ?, ?, ?)",
            (meetup_id, body.title, body.note.strip(), admin_token),
        )
    return {"id": meetup_id, "admin_token": admin_token}


@app.get("/api/meetups/{meetup_id}")
def get_meetup(
    meetup_id: str,
    x_participant_token: Optional[str] = Header(default=None),
    x_admin_token: Optional[str] = Header(default=None),
):
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        people = conn.execute(
            "SELECT id, name, submitted, voted FROM participants WHERE meetup_id = ? ORDER BY id",
            (meetup_id,),
        ).fetchall()
        names = {p["id"]: p["name"] for p in people}
        avail = conn.execute(
            """SELECT a.participant_id, a.date, a.time_note FROM availability a
               JOIN participants pa ON pa.id = a.participant_id
               WHERE pa.meetup_id = ? ORDER BY a.date, pa.id""",
            (meetup_id,),
        ).fetchall()
        props = conn.execute(
            """SELECT p.participant_id, p.date, p.place FROM proposals p
               JOIN participants pa ON pa.id = p.participant_id
               WHERE pa.meetup_id = ? ORDER BY p.date, pa.id""",
            (meetup_id,),
        ).fetchall()
        vote_rows = conn.execute(
            """SELECT v.participant_id, v.date, v.place FROM votes v
               JOIN participants pa ON pa.id = v.participant_id
               WHERE pa.meetup_id = ? ORDER BY pa.id""",
            (meetup_id,),
        ).fetchall()
        me = _find_participant(conn, meetup_id, x_participant_token)

    # 날짜별: 가능한 사람과 장소 후보
    dates: dict[str, dict] = {}
    for a in avail:
        d = dates.setdefault(a["date"], {"date": a["date"], "people": [], "places": {}})
        d["people"].append({"name": names[a["participant_id"]], "time_note": a["time_note"]})

    candidates: dict[tuple[str, str], dict] = {}
    for p in props:
        key = (p["date"], p["place"])
        cand = candidates.setdefault(
            key, {"date": p["date"], "place": p["place"], "proposers": [], "voters": []}
        )
        cand["proposers"].append(names[p["participant_id"]])
    for v in vote_rows:
        cand = candidates.get((v["date"], v["place"]))
        if cand is not None:  # 후보가 지워졌으면 그 표는 세지 않는다
            cand["voters"].append(names[v["participant_id"]])

    date_list = []
    for d in sorted(dates.values(), key=lambda x: x["date"]):
        d["places"] = [
            {"place": c["place"], "proposers": c["proposers"]}
            for c in candidates.values()
            if c["date"] == d["date"]
        ]
        date_list.append(d)

    cand_list = sorted(
        candidates.values(), key=lambda c: (-len(c["voters"]), c["date"], c["place"])
    )

    result = {
        "id": m["id"],
        "title": m["title"],
        "note": m["note"],
        "phase": m["phase"],
        "final": (
            {"date": m["final_date"], "place": m["final_place"]}
            if m["phase"] == "done"
            else None
        ),
        "participants": [
            {"name": p["name"], "submitted": bool(p["submitted"]), "voted": bool(p["voted"])}
            for p in people
        ],
        "dates": date_list,
        "candidates": cand_list,
        "is_admin": bool(
            x_admin_token and hmac.compare_digest(m["admin_token"], x_admin_token)
        ),
        "me": None,
    }

    if me is not None:
        my_places: dict[str, list[str]] = {}
        for p in props:
            if p["participant_id"] == me["id"]:
                my_places.setdefault(p["date"], []).append(p["place"])
        result["me"] = {
            "name": me["name"],
            "entries": [
                {"date": a["date"], "time_note": a["time_note"], "places": my_places.get(a["date"], [])}
                for a in avail
                if a["participant_id"] == me["id"]
            ],
            "votes": [
                {"date": v["date"], "place": v["place"]}
                for v in vote_rows
                if v["participant_id"] == me["id"]
                and (v["date"], v["place"]) in candidates
            ],
        }
    return result


@app.post("/api/meetups/{meetup_id}/participants", status_code=201)
def join(meetup_id: str, body: JoinIn):
    token = secrets.token_urlsafe(24)
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        if m["phase"] == "done":
            raise HTTPException(409, "이미 약속이 확정된 모임입니다")
        exists = conn.execute(
            "SELECT 1 FROM participants WHERE meetup_id = ? AND name = ?",
            (meetup_id, body.name),
        ).fetchone()
        if exists:
            raise HTTPException(409, "이미 같은 이름이 있습니다. 다른 이름을 써 주세요")
        conn.execute(
            "INSERT INTO participants (meetup_id, name, token) VALUES (?, ?, ?)",
            (meetup_id, body.name, token),
        )
    return {"name": body.name, "token": token}


@app.put("/api/meetups/{meetup_id}/me")
def save_my_entries(
    meetup_id: str,
    body: MyEntriesIn,
    x_participant_token: Optional[str] = Header(default=None),
):
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        if m["phase"] != "collect":
            raise HTTPException(409, "날짜·장소를 올리는 단계가 끝났습니다")
        me = _require_participant(conn, meetup_id, x_participant_token)
        conn.execute("DELETE FROM availability WHERE participant_id = ?", (me["id"],))
        conn.execute("DELETE FROM proposals WHERE participant_id = ?", (me["id"],))
        for e in body.entries:
            conn.execute(
                "INSERT INTO availability (participant_id, date, time_note) VALUES (?, ?, ?)",
                (me["id"], e.date, e.time_note),
            )
            for place in e.places:
                conn.execute(
                    "INSERT INTO proposals (participant_id, date, place) VALUES (?, ?, ?)",
                    (me["id"], e.date, place),
                )
        conn.execute(
            "UPDATE participants SET submitted = ? WHERE id = ?",
            (1 if body.entries else 0, me["id"]),
        )
    return {"ok": True}


@app.put("/api/meetups/{meetup_id}/me/votes")
def save_my_votes(
    meetup_id: str,
    body: MyVotesIn,
    x_participant_token: Optional[str] = Header(default=None),
):
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        if m["phase"] != "vote":
            raise HTTPException(409, "지금은 투표 단계가 아닙니다")
        me = _require_participant(conn, meetup_id, x_participant_token)
        valid = _candidates(conn, meetup_id)
        choices = {(c.date, c.place) for c in body.votes}
        unknown = choices - valid
        if unknown:
            raise HTTPException(422, "후보에 없는 날짜·장소가 있습니다")
        conn.execute("DELETE FROM votes WHERE participant_id = ?", (me["id"],))
        for d, place in choices:
            conn.execute(
                "INSERT INTO votes (participant_id, date, place) VALUES (?, ?, ?)",
                (me["id"], d, place),
            )
        conn.execute(
            "UPDATE participants SET voted = ? WHERE id = ?",
            (1 if choices else 0, me["id"]),
        )
    return {"ok": True}


@app.post("/api/meetups/{meetup_id}/phase")
def set_phase(
    meetup_id: str,
    body: PhaseIn,
    x_admin_token: Optional[str] = Header(default=None),
):
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        _require_admin(m, x_admin_token)
        if body.phase == "vote" and not _candidates(conn, meetup_id):
            raise HTTPException(409, "장소 후보가 하나도 없어서 투표를 시작할 수 없습니다")
        conn.execute(
            "UPDATE meetups SET phase = ?, final_date = NULL, final_place = NULL WHERE id = ?",
            (body.phase, meetup_id),
        )
    return {"phase": body.phase}


@app.post("/api/meetups/{meetup_id}/final")
def finalize(
    meetup_id: str,
    body: Choice,
    x_admin_token: Optional[str] = Header(default=None),
):
    with db.connect() as conn:
        m = _get_meetup(conn, meetup_id)
        _require_admin(m, x_admin_token)
        if m["phase"] != "vote":
            raise HTTPException(409, "투표 단계에서만 확정할 수 있습니다")
        if (body.date, body.place) not in _candidates(conn, meetup_id):
            raise HTTPException(422, "후보에 없는 날짜·장소입니다")
        conn.execute(
            "UPDATE meetups SET phase = 'done', final_date = ?, final_place = ? WHERE id = ?",
            (body.date, body.place, meetup_id),
        )
    return {"date": body.date, "place": body.place}
