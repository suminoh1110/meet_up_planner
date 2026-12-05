# meet_up_planner

서로 다른 지역에 사는 여러 친구가 만날 날짜·시간·장소를 정하는 웹사이트.

## 사용 흐름

1. **가능한 날짜 고르기** — 각자 캘린더에서 만날 수 있는 날짜(와 시간)를 모두 선택한다.
2. **장소 후보 올리기** — 고른 날짜마다 원하는 만남 장소를 적어 올린다.
3. **투표** — 모두 올리고 나면 날짜와 장소에 투표한다. **중복 투표**가 가능해서, 나에게 가장 좋은 곳이 아니어도 갈 수 있는 곳은 모두 표시한다. 약속이 성사되지 않는 경우를 줄이기 위해서다.
4. **결정** — 표를 가장 많이 받은 날짜·장소 조합으로 약속을 정한다.

## 추가 기능 (계획)

- **중간 지점 추천** — 네이버 지도·카카오맵 같은 지도 서비스의 대중교통 소요 시간을 이용해, 참가자들의 이동 시간이 고르게 짧은 장소를 추천한다.

## 실행 방법

Python 3.12 기준.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m uvicorn app.main:app --reload
```

브라우저에서 <http://localhost:8000> 을 연다. 데이터는 `data/meetup.db`(SQLite)에 저장되고, `DATABASE_PATH` 환경변수로 위치를 바꿀 수 있다.

테스트:

```powershell
.venv\Scripts\python -m pytest
```

## 구조

| 경로 | 내용 |
| --- | --- |
| `app/main.py` | FastAPI 서버와 API |
| `app/db.py` | SQLite 스키마와 연결 |
| `app/static/` | 화면 (HTML·CSS·JS, 빌드 도구 없음) |
| `tests/` | API 테스트 |

## 사용 방법

- **모임장**: 첫 화면에서 모임을 만들고 "초대 링크 복사"로 친구들에게 링크를 보낸다. 모임을 만든 기기에 관리 권한이 저장된다. 다른 기기에서 관리하려면 "관리 링크 복사"를 쓴다(친구들에게 보내지 않는다).
- **참가자**: 링크를 열고 이름을 등록한다. 캘린더에서 가능한 날을 모두 누르고, 날짜마다 시간 메모와 장소(최대 5곳)를 적어 저장한다. 다른 친구가 같은 날짜에 올린 장소는 한 번에 추가할 수 있다.
- **투표**: 모임장이 투표를 열면 (날짜, 장소) 후보가 나온다. 갈 수 있는 후보는 모두 체크한다. 전원이 투표한 후보에는 "전원 가능" 표시가 붙는다.
- **확정**: 모임장이 후보 옆 "이걸로 확정"을 누른다. 확정을 취소하고 투표로 돌아갈 수도 있다.

로그인은 없다. 이름 등록 시 받은 토큰이 브라우저에 저장되어 본인을 구분한다. 다른 기기에서 이어서 하려면 페이지 아래 "다른 기기에서 이어서 하기 링크"를 쓴다.

## GitHub Pages 배포

Pages는 정적 화면만 호스팅하므로 API는 Render에서 별도로 실행한다. 이 저장소는 루트의 `index.html`과 `meetup.html`을 사용하며, CSS·JS는 `./app/static/` 상대 경로로 불러온다. `config.js`의 API 주소와 `render.yaml`의 서비스 이름은 서로 맞아야 한다.

1. GitHub 저장소의 **Settings → Pages**에서 배포 방식을 **Deploy from a branch**로 선택한다.
2. 브랜치 `feat/basic-site`, 폴더 `/ (root)`를 선택하고 저장한다.
3. Render에서 **New → Blueprint**로 이 저장소와 `render.yaml`을 연결해 API 서비스를 만든다. Blueprint에는 SQLite 파일을 배포 후에도 보존하기 위해 유료 서비스와 영속 디스크가 설정돼 있다.
4. Pages 주소가 `https://suminoh1110.github.io/meet_up_planner/`인지 확인한다. 주소가 다르면 Render의 `CORS_ORIGINS`와 `config.js`를 함께 바꾼다.

Render 서비스가 준비되면 `https://meet-up-planner-api.onrender.com/` 응답을 확인하고, Pages에서 모임 생성·초대·투표를 점검한다. GitHub Pages 설정과 Render Blueprint 연결은 각 계정의 대시보드에서 저장해야 배포가 시작된다.

## 상태

- [x] 날짜 선택 · 날짜별 장소 올리기 · 중복 투표 · 확정
- [ ] 중간 지점 추천 (대중교통 소요 시간 API 검토 필요)
- [ ] Pages와 API 호스팅 계정 연결 및 공개 배포
