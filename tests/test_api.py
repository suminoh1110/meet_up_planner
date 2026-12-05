import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "test.db"))
    from app.main import app

    with TestClient(app) as c:
        yield c


def make_meetup(client, title="연말 모임"):
    res = client.post("/api/meetups", json={"title": title})
    assert res.status_code == 201
    return res.json()


def join(client, mid, name):
    res = client.post(f"/api/meetups/{mid}/participants", json={"name": name})
    assert res.status_code == 201, res.text
    return {"X-Participant-Token": res.json()["token"]}


def admin(m):
    return {"X-Admin-Token": m["admin_token"]}


def test_pages_served(client):
    assert client.get("/").status_code == 200
    m = make_meetup(client)
    assert "meetup.js" in client.get(f"/m/{m['id']}").text


def test_full_flow(client):
    m = make_meetup(client)
    mid = m["id"]
    a = join(client, mid, "민지")
    b = join(client, mid, "준호")

    r = client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": [
        {"date": "2027-01-09", "time_note": "오후", "places": ["대전역", " 대전역 ", "천안"]},
        {"date": "2027-01-10", "places": []},
    ]})
    assert r.status_code == 200, r.text
    client.put(f"/api/meetups/{mid}/me", headers=b, json={"entries": [
        {"date": "2027-01-09", "places": ["대전역"]},
    ]})

    s = client.get(f"/api/meetups/{mid}", headers=a).json()
    assert s["phase"] == "collect"
    assert [p["submitted"] for p in s["participants"]] == [True, True]
    jan9 = next(d for d in s["dates"] if d["date"] == "2027-01-09")
    assert {p["name"] for p in jan9["people"]} == {"민지", "준호"}
    daejeon = next(p for p in jan9["places"] if p["place"] == "대전역")
    assert daejeon["proposers"] == ["민지", "준호"]  # 공백 정리 후 중복 제거
    assert s["me"]["name"] == "민지"
    assert s["is_admin"] is False

    # 참가자는 단계를 바꿀 수 없다
    assert client.post(f"/api/meetups/{mid}/phase", headers=a, json={"phase": "vote"}).status_code == 403
    # 수집 단계에서는 투표할 수 없다
    assert client.put(f"/api/meetups/{mid}/me/votes", headers=a,
                      json={"votes": [{"date": "2027-01-09", "place": "대전역"}]}).status_code == 409

    assert client.post(f"/api/meetups/{mid}/phase", headers=admin(m), json={"phase": "vote"}).status_code == 200
    # 투표 단계에서는 날짜를 고칠 수 없다
    assert client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": []}).status_code == 409

    # 중복 투표
    r = client.put(f"/api/meetups/{mid}/me/votes", headers=a, json={"votes": [
        {"date": "2027-01-09", "place": "대전역"},
        {"date": "2027-01-09", "place": "천안"},
    ]})
    assert r.status_code == 200, r.text
    client.put(f"/api/meetups/{mid}/me/votes", headers=b,
               json={"votes": [{"date": "2027-01-09", "place": "대전역"}]})
    # 후보에 없는 곳에는 투표할 수 없다
    assert client.put(f"/api/meetups/{mid}/me/votes", headers=b,
                      json={"votes": [{"date": "2027-01-09", "place": "부산"}]}).status_code == 422

    s = client.get(f"/api/meetups/{mid}", headers=admin(m)).json()
    assert s["is_admin"] is True
    top = s["candidates"][0]
    assert (top["date"], top["place"], top["voters"]) == ("2027-01-09", "대전역", ["민지", "준호"])
    assert all(p["voted"] for p in s["participants"])

    # 확정
    assert client.post(f"/api/meetups/{mid}/final", headers=a,
                       json={"date": "2027-01-09", "place": "대전역"}).status_code == 403
    r = client.post(f"/api/meetups/{mid}/final", headers=admin(m),
                    json={"date": "2027-01-09", "place": "대전역"})
    assert r.status_code == 200
    s = client.get(f"/api/meetups/{mid}").json()
    assert s["phase"] == "done"
    assert s["final"] == {"date": "2027-01-09", "place": "대전역"}
    # 확정 후에는 새로 참가할 수 없다
    assert client.post(f"/api/meetups/{mid}/participants", json={"name": "새친구"}).status_code == 409

    # 확정 취소 → 투표로 돌아가면 결과가 지워진다
    client.post(f"/api/meetups/{mid}/phase", headers=admin(m), json={"phase": "vote"})
    assert client.get(f"/api/meetups/{mid}").json()["final"] is None


def test_validation(client):
    m = make_meetup(client)
    mid = m["id"]
    a = join(client, mid, "민지")

    assert client.post("/api/meetups", json={"title": "   "}).status_code == 422
    assert client.post(f"/api/meetups/{mid}/participants", json={"name": "민지"}).status_code == 409
    assert client.put(f"/api/meetups/{mid}/me", headers=a,
                      json={"entries": [{"date": "2027-1-9"}]}).status_code == 422
    assert client.put(f"/api/meetups/{mid}/me", headers=a,
                      json={"entries": [{"date": "2027-02-30"}]}).status_code == 422
    assert client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": [
        {"date": "2027-01-09"}, {"date": "2027-01-09"}]}).status_code == 422
    assert client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": [
        {"date": "2027-01-09", "places": [str(i) for i in range(6)]}]}).status_code == 422
    # 토큰 없이 저장할 수 없다
    assert client.put(f"/api/meetups/{mid}/me", json={"entries": []}).status_code == 401
    # 후보가 없으면 투표를 시작할 수 없다
    assert client.post(f"/api/meetups/{mid}/phase", headers=admin(m), json={"phase": "vote"}).status_code == 409
    assert client.get("/api/meetups/없는모임").status_code == 404


def test_removing_date_drops_proposals(client):
    m = make_meetup(client)
    mid = m["id"]
    a = join(client, mid, "민지")
    client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": [
        {"date": "2027-01-09", "places": ["대전역"]}]})
    client.put(f"/api/meetups/{mid}/me", headers=a, json={"entries": []})
    s = client.get(f"/api/meetups/{mid}", headers=a).json()
    assert s["dates"] == [] and s["candidates"] == []
    assert s["participants"][0]["submitted"] is False
