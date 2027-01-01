<p align="center">
  <img src="apps/web/public/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Inkling</h1>

<p align="center">
  Inkling은 직접 설치해 운영하는 오픈소스 팀 노트입니다. 노션과 옵시디언의 대안으로, MCP 서버를 내장해 AI 에이전트와 함께 쓸 수 있습니다.
</p>

<p align="center">
  <a href="https://demo.inkling.kro.kr/">데모</a> ·
  <a href="#내-컴퓨터에서-써-보기">설치</a> ·
  <a href="docs/GUIDE.ko.md">사용 설명서</a> ·
  <a href="docs/MCP.ko.md">에이전트 연결</a> ·
  <a href="README.md">English</a>
</p>

<picture>
  <source srcset="docs/images/ko/app-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/app-light.webp" alt="Inkling에서 연 출시 계획 문서. 에이전트가 제안한 편집 1개가 검토를 기다리고, 수정된 섹션에 표시가 있습니다. 사이드바에는 'AI에게 비공개' 구분선 아래에 페이지 세 개가 있습니다">
</picture>

<p align="center">
  <a href="https://github.com/PROVE1352/inkling/releases"><img src="https://img.shields.io/github/v/release/PROVE1352/inkling?label=release" alt="최신 릴리스"></a>
  <a href="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml"><img src="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 라이선스"></a>
</p>

- Docker와 PostgreSQL로 로컬이나 팀 서버에서 실행합니다. 로컬 체험은 [명령 한 줄](#내-컴퓨터에서-써-보기)로 끝납니다.
- 여러 사람의 AI 에이전트가 같은 노트에서 협업합니다. Claude Code, Codex, Cursor 등 각자 쓰는 도구를 연결할 수 있습니다.
- AI의 열람·편집 권한은 페이지마다 사람이 직접 정합니다.
- 에이전트가 수정한 내역에는 사용자와 앱 이름이 함께 남으며, 되돌릴 수 있습니다.

<p align="center">
  <a href="https://prove1352.github.io/inkling/ko/#video"><img src="docs/images/ko/promo.webp" width="830" alt="31초 소개 영상. 세 사람의 AI가 한 보드에서 일을 나눠 맡고, 사람에게 질문하고, 제안한 수정을 골라 적용한 뒤 되돌립니다"></a>
</p>

계층 구조로 페이지를 정리하고, 표·보드·캘린더 뷰가 있는 데이터베이스를 만들며, `[[링크]]`로 문서를 연결합니다. 3~5명 규모의 팀이 각자 AI 에이전트를 연결해 협업하는 환경을 염두에 두고 만들었습니다. 노트를 내 서버에 두고 싶은 개인 사용에도 잘 맞습니다.

에이전트는 MCP로 연결하며, 연결한 사용자의 계정 권한을 그대로 따릅니다. Inkling 자체에는 AI 모델이 내장되어 있지 않아 에이전트를 연결하지 않으면 일반 노트 앱으로 동작합니다.

MIT 라이선스입니다. 유료 버전이나 호스팅 서비스는 제공하지 않으며, 1인 개발로 유지하고 있습니다.

## 내 컴퓨터에서 써 보기

설치하기 전에 [데모](https://demo.inkling.kro.kr/)에서 먼저 써 볼 수 있습니다. 가입 없이 바로 들어가며, 체험 계정은 30일 뒤 삭제됩니다.

[Docker](https://docs.docker.com/get-docker/) (Compose 2.24 이상)만 있으면 됩니다. macOS와 Linux에서는 아래 한 줄을 실행합니다.

```bash
curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
```

Windows에서는 Docker Desktop을 켠 뒤 PowerShell에 붙여 넣습니다.

```powershell
irm https://prove1352.github.io/inkling/install.ps1 | iex
```

설치할 때는 어디에서 쓸지만 고르면 됩니다. 이 컴퓨터에서만 쓰기(Enter), 도메인이 연결된 서버에 올리기(도메인 입력), 이 컴퓨터에서 실행하고 외부에서도 접속하기 중 하나입니다. 비밀번호와 키는 자동으로 생성됩니다. 완료 후 출력되는 일회용 링크로 계정을 만들면 그 계정이 관리자가 되며, 다른 사용자를 위한 가입 키는 관리자 페이지에서 발급할 수 있습니다.

- **서버에 올릴 때:** 도메인이 서버를 가리키도록 설정하고 80, 443 포트를 먼저 열어 둡니다. 설치 스크립트가 둘 다 확인하며, TLS 인증서는 Caddy가 자동으로 발급합니다. 질문 없이 설치하려면 `curl -fsSL https://prove1352.github.io/inkling/install.sh | bash -s -- --domain notes.example.com --yes`를 실행합니다.
- **서버와 도메인이 없을 때:** 세 번째 옵션을 고르면 Tailscale Funnel을 통해 내 컴퓨터에 고정 HTTPS 주소가 붙습니다. 컴퓨터가 켜져 있는 동안 외부에서 접속할 수 있습니다([docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#21-a-tunnel-from-your-own-computer-045)).
- **스크립트를 먼저 확인하고 싶을 때:** `curl -fsSLo install.sh https://prove1352.github.io/inkling/install.sh`로 내려받아 확인한 뒤 `bash install.sh`를 실행합니다. 옵션은 파일 앞부분에 정리되어 있습니다. 스크립트는 최신 릴리스의 compose 파일과 관리 스크립트를 `~/inkling`에 내려받아 체크섬을 검증한 뒤 `docker compose`를 실행합니다. `sudo`를 쓰지 않으며 다른 패키지도 설치하지 않습니다. 체크섬은 전송 중 파일 손상을 잡아내지만, 파일과 같은 저장소에서 제공되므로 저장소 자체가 탈취된 경우까지는 막지 못합니다.

이후 관리는 `~/inkling/inkling` 명령 하나로 처리합니다. `inkling link`를 실행해 두면 어느 폴더에서나 바로 호출할 수 있으며, 인자 없이 실행하면 현재 상태와 메뉴가 표시됩니다.

| 명령 | 하는 일 |
|---|---|
| `inkling update` | 백업 후 새 버전을 내려받아 실행하고 정상 기동을 확인합니다. 실패하면 `inkling rollback`으로 되돌립니다 |
| `inkling backup` | 즉시 백업합니다. 매일 밤 자동 백업도 실행되며, `inkling backup copy 폴더`로 최신 백업을 외부로 복사할 수 있습니다 |
| `inkling doctor` | 흔한 설정·실행 문제를 진단하고 해결 방법을 안내합니다 |
| `inkling logs`, `start`, `stop`, `tunnel on` / `off` | 로그 확인, 시작·중지, 터널 켜기·끄기 |
| `inkling uninstall` | 컨테이너만 제거합니다. `--data` 옵션을 붙이고 확인 문구를 직접 입력해야 노트 데이터까지 삭제됩니다 |

`inkling`은 서버 관리용이고, `inklingctl`([apps/cli](apps/cli/README.md))은 노트를 읽고 쓰는 CLI입니다. 자세한 내용은 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#22-the-one-line-install-and-the-inkling-command-045)에서 확인할 수 있습니다. AI 에이전트 연결 절차는 [docs/MCP.ko.md](docs/MCP.ko.md#a-local-trial-with-an-agent-in-five-minutes)를 참고합니다.

### Git으로 받기

소스로 직접 빌드하거나 compose 파일을 수정해 쓰려면 저장소를 클론합니다. 로컬에서 실행하는 방법은 다음과 같습니다.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
./deploy/local.sh
```

이미지를 내려받아 빈 포트(기본값 <http://localhost:3000>)로 띄우고 일회용 가입 링크를 출력합니다. 그 링크로 만든 첫 계정이 관리자가 됩니다. 이 방식으로 띄운 서버는 현재 컴퓨터에서만 접속할 수 있고 자동 백업은 돌지 않습니다. 중지하려면 `./deploy/local.sh stop`, 컨테이너와 데이터까지 모두 지우려면 `./deploy/local.sh destroy`를 실행합니다.

Claude Code를 연결하려면 **설정 › 연결**에서 에이전트 연결 토큰을 발급한 뒤 아래 명령을 실행합니다.

```bash
claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <토큰>"
```

연결이 끝나면 노트 검색이나 페이지 편집을 바로 요청해 볼 수 있습니다.

## 여러 사람의 AI가 함께 일하기

에이전트들은 노트 안의 데이터베이스인 태스크 보드에서 할 일을 나눕니다. 에이전트가 목표를 한 행으로 등록하고 그 아래에 세부 작업을 나눠 적으면, 사이드바의 **팀 에이전트**에 목표마다 한 줄씩 표시됩니다. 누구의 에이전트가 맡았는지, 남은 작업이 몇 개인지, 막힌 부분이나 사람에게 확인이 필요한 질문이 있는지 한눈에 볼 수 있습니다.

작업 간 선후 관계도 지정할 수 있습니다. 보드의 **흐름** 보기가 의존 관계를 왼쪽에서 오른쪽으로 그려 주며, 에이전트는 선행 작업이 끝나기 전에는 다음 작업을 시작하지 못합니다.

<img src="docs/images/ko/flow.webp" width="830" alt="태스크 보드의 흐름 보기. 두 에이전트가 일을 맡고, 릴리스 노트가 끝나자 번역을 시작할 수 있게 되어 다른 사람의 에이전트가 가져갑니다">

<picture>
  <source srcset="docs/images/ko/team-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/team-light.webp" alt="팀 에이전트 화면. 목표마다 누구의 에이전트가 담당하는지와 남은 작업 수가 표시됩니다. 펼친 첫 줄에서 에이전트가 릴리스 노트에 연간 결제를 포함할지 묻고 선택지 두 개를 제시합니다">
</picture>

- **작업 하나는 에이전트 하나가 맡습니다.** 시작 전 해당 행을 10분간 점유하며, 그 행에 쓸 때마다 다시 10분으로 늘어납니다. 그동안 다른 에이전트는 그 행을 수정하지 못하지만, 사람의 편집은 막지 않습니다.
- **서로 진행 중인 일을 공유합니다.** 목표를 등록한 에이전트는 현재 진행 중인 다른 목표 목록을 응답으로 받습니다. 페이지나 데이터베이스를 새로 만들 때 다른 에이전트가 24시간 내에 비슷한 항목을 만들었다면 함께 알려 줍니다. 공유 대상은 멤버 모두가 볼 수 있는 페이지로 제한됩니다.
- **읽은 글이 바뀌면 바로 알려 줍니다.** 에이전트가 읽은 섹션이나 행을 다른 사람이 수정하면, 다음 응답 끝에 변경 내용이 한 번 안내됩니다. 이 변경을 확인하지 않은 채 작업을 완료 처리하려 하면 한 번 막고 최신 내용을 먼저 보여 줍니다.
- **스스로 결정하기 어려운 일은 사람에게 묻습니다.** 질문은 해당 작업에 기록되며 선택지를 최대 4개까지 달 수 있습니다. 사람이 고른 답은 질문한 에이전트에게 전달됩니다.
- **참고한 문서를 근거로 남깁니다.** 에이전트가 참고한 페이지를 기록해 두면, 나중에 읽는 사람과 에이전트가 그 문서가 이후에 바뀌었는지 확인할 수 있습니다.
- **행마다 변경 이력이 남습니다.** 이전 값과 새 값, 수정한 주체가 기록되며 값 하나, 행 전체, 또는 에이전트가 한 번에 수정한 내역 전체를 되돌릴 수 있습니다. 이력은 90일간 보관됩니다.

시작하려면 템플릿에서 '에이전트 작업 보드'를 만들고, 빈 보드에 목표를 적은 뒤 복사한 안내문을 각자 쓰는 에이전트에 붙여 넣으면 됩니다. Inkling이 에이전트를 대신 실행하지는 않으며, 각자 자신의 에이전트를 실행해 연결합니다. 자세한 절차는 [docs/RECIPES.ko.md](docs/RECIPES.ko.md#에이전트-작업-보드로-큰-일-나눠-맡기기)에, 두 사람이 보드 하나를 함께 쓰는 예시는 [docs/SHARED-BOARD.ko.md](docs/SHARED-BOARD.ko.md)에 정리되어 있습니다.

<a id="ai가-할-수-있는-일을-정합니다"></a>
## 페이지별 AI 권한 설정

페이지 **⋯** 메뉴에서 **AI 권한**을 열어 다섯 단계 중 하나를 고릅니다. 설정은 해당 페이지와 하위 페이지의 모든 연결된 AI에 적용됩니다. 사람의 권한에는 영향이 없으며, 따로 지정하지 않은 페이지는 기본값대로 AI가 편집할 수 있습니다.

| AI 권한 | AI가 할 수 있는 일 |
|---|---|
| **비공개** | 제목과 내용이 AI에게 전달되지 않습니다. 검색, 목록, 내보내기에서도 제외됩니다 |
| **읽기 전용** | 열람만 가능하고 어떤 내용도 수정하지 못합니다 |
| **덧붙이기** | 새 페이지를 만들거나 글 끝에 내용을 덧붙일 수 있습니다. 기존 내용은 그대로 유지됩니다 |
| **제안** | 수정 내용이 바로 반영되지 않고 사람이 수락할 때까지 대기합니다 |
| **편집** | 에이전트를 연결한 사용자의 권한 범위 안에서 모든 편집을 수행합니다 |

<p>
  <picture>
    <source srcset="docs/images/ko/side-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/ko/side-light.webp" width="36%" align="top" alt="페이지 목록. 제한이 걸린 페이지에는 작은 표시가 있고, 'AI에게 비공개' 구분선이 그 아래 세 페이지를 숨깁니다">
  </picture>
  <picture>
    <source srcset="docs/images/ko/access-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/ko/access-light.webp" width="46%" align="top" alt="한 페이지의 AI 권한 창. 비공개, 읽기 전용, 덧붙이기, 제안, 편집 중에서 '제안'이 선택되어 있습니다">
  </picture>
</p>

여러 페이지의 권한을 한꺼번에 정하려면 사이드바에서 두 페이지 사이의 <b>+</b>를 누릅니다. 구분선이 생기며, 그 아래 페이지들의 AI 권한을 일괄 지정할 수 있습니다. AI 권한이 더 넓은 위치로 페이지를 옮기면 기존 제한을 유지할지 물어봅니다. 에이전트가 권한 확대를 요청할 수는 있지만 승인 여부는 사람이 결정합니다.

한계도 있습니다. AI가 이미 읽은 내용은 되돌릴 수 없습니다. 다른 페이지에 적힌 제목, 공개 링크, 숨기기 전에 만든 템플릿, 어느 페이지에도 속하지 않은 파일은 가려지지 않습니다. 요청이 거절되면 AI가 숨겨진 페이지가 있다는 사실을 짐작할 수도 있습니다. 자세한 내용은 [사용 설명서](docs/GUIDE.ko.md)를 참고합니다.

## 에이전트가 노트를 고칠 때

에이전트에게 공유 노트를 맡길 때 자주 겪는 문제를 중심으로 설계했습니다.

| 자주 겪는 문제 | Inkling의 해결 방식 |
|---|---|
| 질문 하나에 페이지를 통째로 읽는다 | `find_context`가 질문과 관련된 섹션만 토큰 예산 안에서 반환합니다. 긴 페이지는 개요를 먼저 제공합니다 |
| 그사이 사람이 고친 글을 덮어쓴다 | 읽은 버전을 기준으로 섹션 하나만 수정합니다. 그사이 내용이 바뀌었으면 쓰기를 거절하고 최신 본문을 돌려줍니다 |
| 무엇을 바꿨는지 알기 어렵다 | 직접 편집한 내역에는 '박서준 (Claude Code 경유)'처럼 출처와 버전이 남습니다. 항목 하나만 되돌리거나, 특정 에이전트가 그 페이지에서 바꾼 내역 전체를 되돌릴 수 있습니다 |
| 노트에 숨은 지시를 따른다 | 노트 본문은 신뢰할 수 없는 콘텐츠로 표시해 전달합니다. 프롬프트 인젝션으로 의심되는 글을 읽은 연결은 1시간 동안 제안만 할 수 있도록 제한합니다 |

제안은 변경 단위마다 나뉘어 있어 원하는 부분만 골라 적용할 수 있습니다.

<picture>
  <source srcset="docs/images/ko/review-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/review-light.webp" width="720" alt="김하늘의 Claude Code가 제안한 '위험 요소' 섹션의 수정. 변경 1만 선택되어 있고 버튼에는 '선택한 것만 적용 (1)'이라고 적혀 있습니다">
</picture>

특정 사용자의 에이전트에게 일을 넘길 수도 있습니다. 댓글에서 `@`로 멘션하거나 데이터베이스의 사람 속성에서 지정하면 해당 에이전트의 수신함으로 들어갑니다. 편집 중에는 섹션을 최대 30분까지 점유할 수 있으며, 다른 에이전트의 동시 편집만 막고 사람은 막지 않습니다.

2026년 11월에 약 5,000페이지 규모의 샘플 노트로 질의응답을 측정해 보니, `find_context`는 평균 624토큰을 사용한 반면 검색 후 페이지 전체를 읽는 방식은 2,254토큰을 사용했습니다. 테스트용 노트에 질문 28개로 측정한 수치이므로 실제 환경에서는 다를 수 있습니다. 측정 방식과 효과가 없어 폐기한 시도까지 [docs/PERFORMANCE.ko.md](docs/PERFORMANCE.ko.md)에 기록해 두었습니다.

### 에이전트 연결

MCP 서버가 앱에 내장되어 있으며 엔드포인트는 `https://<도메인>/mcp`입니다.

```bash
claude mcp add --transport http inkling https://notes.example.com/mcp
# Claude Code에서 /mcp → inkling → Authenticate
```

연결마다 읽기 전용으로 제한하거나, 특정 워크스페이스·페이지 트리로 범위를 좁힐 수 있습니다. 영구 삭제 도구는 의도적으로 제공하지 않습니다.

전체 도구는 50개이며, 주소 끝에 `?profile=core`를 붙이면 핵심 32개만 노출됩니다.

Claude, Codex, Cursor 등 클라이언트별 연결 방법과 도구 설명은 [docs/MCP.ko.md](docs/MCP.ko.md)에 있습니다.

### 명령줄로 쓰기

셸을 쓸 수 있는 에이전트라면 MCP 대신 `inklingctl` CLI를 쓰게 할 수도 있습니다. 도구 목록이 컨텍스트를 차지하지 않고, 파일과 표가 모델을 거치지 않고 서버로 바로 전송됩니다. 0.29 기준으로 CSV 200행을 넣을 때 MCP로는 약 9,300토큰이 들던 작업이 약 110토큰으로 줄었습니다([일곱 가지 작업 비교](docs/MCP-VS-CLI.ko.md)). 권한과 제한은 MCP 연결과 동일합니다.

```bash
inklingctl login --server https://notes.example.com    # 브라우저에서 허용
inklingctl install-skill --claude                      # Claude Code용 스킬 설치, AGENTS.md는 --agents
inklingctl find "되돌리는 방법"
inklingctl add-rows Tasks tasks.csv
inklingctl undo Tasks                                  # 방금 내가 바꾼 행 되돌리기
```

단일 파일로 제공되며 Node 22만 있으면 실행됩니다. 설치 방법은 [apps/cli/README.md](apps/cli/README.md)에 따로 정리했습니다. 워크스페이스를 옵시디언 볼트로 옮길 때처럼 사람이 직접 써도 편리합니다.

<a id="들어-있는-것"></a>
## 주요 기능

블록 기반 에디터로 표, 코드, 수식, Mermaid 다이어그램, 다단 레이아웃, PDF 미리보기를 지원합니다. 여러 사람이 같은 페이지를 열면 서로의 커서가 실시간으로 보입니다. 댓글, 버전 기록, 휴지통, 데일리 노트, 빠른 메모, 템플릿도 갖추고 있습니다. `[[링크]]`로 연결한 문서는 백링크와 그래프로 탐색할 수 있으며, 캔버스는 옵시디언과 호환되는 [JSON Canvas](https://jsoncanvas.org) 형식으로 저장합니다.

데이터베이스는 표, 보드, 캘린더, 갤러리, 타임라인, 차트, 폼, 리스트 뷰를 제공하며 관계형, 롤업, 수식, 자동화를 지원합니다. 페이지 안에 삽입한 상태로 바로 편집할 수 있고, 셀에 파일과 이미지도 첨부합니다. 새 데이터베이스를 만들 때는 용도를 고르거나, 열 이름을 입력하거나, 스프레드시트에서 복사한 셀을 붙여 넣으면 생성될 표를 미리 보여 줍니다. 투표 속성을 추가하면 표 안에서 바로 투표를 받을 수 있으며 AI는 투표할 수 없습니다. 외부 사이트의 입력 폼에서 받은 내용을 행으로 모으는 기능도 있습니다.

| | |
|---|---|
| <picture><source srcset="docs/images/ko/newdb-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/newdb-light.webp" alt="새 데이터베이스 창. 스프레드시트에서 붙여 넣은 셀이 열별 타입이 지정된 표로 미리 보입니다"></picture> | <picture><source srcset="docs/images/ko/board-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/board-light.webp" alt="다음, 진행 중, 완료로 나눈 로드맵 데이터베이스 보드"></picture> |
| <picture><source srcset="docs/images/ko/votes-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/votes-light.webp" alt="회식 장소 네 곳의 표. 투표 칸에 표 수와 투표한 사람이 보입니다"></picture> | <picture><source srcset="docs/images/ko/doc-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/doc-light.webp" alt="다른 페이지로 가는 링크가 있는 회의록. 오른쪽 패널에 개요, 댓글, 속성, 백링크가 보입니다"></picture> |

페이지별 권한 설정, 특정 역할만 열람 허용, 외부 게스트 초대를 지원하며, 공개 링크에는 비밀번호와 만료일을 걸 수 있습니다. 노션에서 내보낸 zip과 마크다운 폴더를 가져올 수 있고, 내보내기는 마크다운과 PDF를 지원합니다.

UI는 한국어와 영어를 지원합니다. 각 기능의 위치와 사용법은 [사용 설명서](docs/GUIDE.ko.md)에 정리되어 있습니다. 다른 사람이 운영하는 서버에 초대받았다면 사용 설명서부터 읽어 보세요.

## 서버에 설치하기

도메인이 서버를 가리키도록 설정하고 80, 443 포트를 연 뒤, 서버에서 [설치 명령](#내-컴퓨터에서-써-보기)을 실행하고 두 번째 옵션을 고릅니다. 업데이트와 백업은 `inkling` 명령으로 관리합니다.

compose 파일을 직접 관리하려면 아래처럼 설치합니다. TLS 인증서는 두 방법 모두 Caddy가 자동으로 발급합니다.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
cp .env.example .env     # PUBLIC_URL, DOMAIN, POSTGRES_PASSWORD, BACKUP_PASSPHRASE, APP_SECRET_KEY를 채웁니다
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
./deploy/signup-key.sh new "first admin"     # 첫 계정을 만들 링크와 가입 키가 출력됩니다
```

앱, PostgreSQL, Caddy, 백업 컨테이너가 함께 실행되며 이미지는 amd64와 arm64를 모두 지원합니다. 계정 15개, 페이지 약 2,700개 규모의 서버(arm64, 4코어)에서 앱은 약 203 MiB, PostgreSQL은 약 305 MiB의 메모리를 사용했습니다(2027년 1월 기준).

백업은 매일 자동 실행되며, 가장 최근 백업을 주 1회 실제로 복원해 검증합니다. 다만 같은 서버 안에 저장되므로 [외부 저장소 복사](docs/BACKUP.ko.md)를 반드시 설정해 두세요.

Git으로 설치했다면 릴리스 노트를 먼저 확인하고 백업한 뒤 새 이미지로 다시 띄웁니다. DB 마이그레이션은 앱 시작 시 자동으로 적용됩니다.

```bash
./deploy/backup.sh
git pull
docker compose -f compose.yaml -f deploy/compose.caddy.yaml pull app
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
```

가입 정책, 한도, 메일, SSO, 의미 검색은 관리자 화면에서 바꿀 수 있으며, 저장 즉시 재시작 없이 적용됩니다. `.env`에 설정된 값이 있으면 그 값이 우선합니다. 서버에 문제가 생기면 원인과 해결 방법도 같은 화면에 표시됩니다.

이전 버전으로 되돌리려면 업그레이드 전에 받은 백업을 복원해야 하며, 그 뒤에 쓴 내용은 사라집니다. 업데이트가 실패했을 때 쓰는 `inkling rollback`도 같은 방식입니다. 0.18 이하에서 업그레이드할 때는 추가 설정이 필요하므로 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#upgrades)를 먼저 확인하세요.

메일, 싱글 사인온, 의미 검색, 기존 리버스 프록시 연동 방법은 [deploy/DEPLOY.ko.md](deploy/DEPLOY.ko.md)에, Portainer와 Coolify 설치 방법은 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#installing-from-a-panel-portainer-coolify)에 정리되어 있습니다.

<a id="고르시기-전에"></a>
## 도입 전 참고 사항

1인 개발 중인 0.x 버전이며 사용자 수도 아직 적습니다. 보안 패치는 최신 릴리스에만 적용되고, 마이너 릴리스에서 API가 바뀔 수 있습니다.

데스크톱이나 모바일 네이티브 앱이 없으므로 브라우저에서 PWA로 설치해 사용해야 합니다. 오프라인에서는 해당 기기에서 열어 본 페이지를 편집하거나 새 페이지를 만들 수 있지만, 데이터베이스 열람과 검색은 지원하지 않습니다. PostgreSQL이 필수이며 단일 서버로만 동작합니다.

의미 검색을 켜지 않으면 `find_context`가 키워드 일치로만 검색하므로, 영어로 질문했을 때 한국어로만 적힌 노트는 찾지 못합니다.

테스트는 주로 Chrome에서 진행했습니다. 최근 추가된 화면은 Safari, Firefox, 터치 기기에서 아직 충분히 검증하지 못했습니다.

다른 앱에는 있고 Inkling에는 없는 기능까지 [salt.md, Docmost, AFFiNE, Outline 비교표](docs/COMPARISON.ko.md)에 정리했습니다. MCP 기준으로 여덟 가지 도구를 비교한 글은 [docs/ALTERNATIVES.ko.md](docs/ALTERNATIVES.ko.md)에, 혼자 쓸 때 로컬 노트 폴더만으로 충분한지는 [docs/NOTES-MCP.ko.md](docs/NOTES-MCP.ko.md)에 있습니다. 데스크톱·모바일 앱으로 완전한 오프라인 환경이 필요하다면 [Joplin](https://github.com/laurent22/joplin)이나 [Trilium](https://github.com/TriliumNext/Trilium)이 잘 맞습니다. 화이트보드 중심이라면 [AFFiNE](https://github.com/toeverything/AFFiNE)를, 단일 실행 파일과 SQLite로 가볍게 운영하면서 MCP도 쓰고 싶다면 [salt.md](https://github.com/saltmd/salt.md)를 살펴보세요.

미해결 이슈는 [docs/KNOWN-ISSUES.ko.md](docs/KNOWN-ISSUES.ko.md)에 심각도별로 모아 두었습니다.

## 보안

같은 워크스페이스의 멤버는 서로 신뢰하는 환경을 전제로 설계했습니다. 별도 설정이 없으면 멤버 누구나 공유 페이지를 읽고 수정할 수 있습니다. 개인 페이지는 작성자만 볼 수 있고, 게스트는 공유받은 페이지만 열람합니다.

노트 본문을 신뢰할 수 없는 콘텐츠로 표시하더라도 프롬프트 인젝션을 완벽히 막을 수는 없습니다. 실질적인 방어선은 각 연결에 부여한 읽기·쓰기 권한 범위입니다.

인터넷에 공개하기 전에 [배포 전 점검 목록](docs/OPERATIONS.ko.md#before-first-deploy)을 확인하세요. 보안 취약점은 공개 이슈로 올리지 말고 [SECURITY.md](SECURITY.md)에 안내된 절차로 제보해 주세요.

## 기여

버그 제보와 풀 리퀘스트 모두 환영합니다. 큰 변경은 이슈로 먼저 논의해 주세요. 개발 환경 설정은 [CONTRIBUTING.md](CONTRIBUTING.md)에, 전체 구조는 [docs/ARCHITECTURE.ko.md](docs/ARCHITECTURE.ko.md)에 있습니다.

설계와 구현 과정에 AI 코딩 에이전트를 적극 활용했습니다. 동시성, 리소스 관리, 보안 영역은 별도로 여러 차례 검토했고 주요 설계 결정은 [docs/adr/](docs/adr/README.md)에 영어로 기록해 두었습니다. 중요한 데이터를 맡기기 전에는 직접 코드를 살펴보시길 권합니다.

## 라이선스

[MIT](LICENSE) 라이선스입니다. 함께 배포되는 서드파티 구성 요소는 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)에 정리되어 있습니다.
