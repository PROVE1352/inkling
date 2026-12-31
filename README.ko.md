<p align="center">
  <img src="apps/web/public/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Inkling</h1>

<p align="center">
  Inkling은 내 컴퓨터나 내 서버에 설치해 쓰는(셀프호스팅) 오픈 소스 팀 노트입니다. 노션과 옵시디언의 대안이고, MCP 서버가 들어 있어 AI 에이전트와 함께 씁니다.
</p>

<p align="center">
  <a href="#내-컴퓨터에서-써-보기">써 보기</a> ·
  <a href="https://prove1352.github.io/inkling/ko/tour/">브라우저로 둘러보기</a> ·
  <a href="docs/GUIDE.ko.md">사용 설명서</a> ·
  <a href="docs/MCP.ko.md">에이전트 연결</a> ·
  <a href="README.md">English</a>
</p>

<picture>
  <source srcset="docs/images/ko/app-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/app-light.webp" alt="Inkling에서 연 출시 계획 문서. 에이전트가 제안한 편집 1개가 검토를 기다리고, 고친 섹션에 표시가 있습니다. 사이드바에는 'AI에게 비공개'라는 구분선이 있고 그 아래에 페이지가 세 개 있습니다">
</picture>

<p align="center">
  <a href="https://github.com/PROVE1352/inkling/releases"><img src="https://img.shields.io/github/v/release/PROVE1352/inkling?label=release" alt="최신 릴리스"></a>
  <a href="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml"><img src="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 라이선스"></a>
</p>

- 내 컴퓨터나 내 서버에서 Docker와 PostgreSQL로 돌아갑니다. 내 컴퓨터에서 써 보는 데는 [명령 한 줄](#내-컴퓨터에서-써-보기)이면 됩니다.
- 여러 사람의 AI 에이전트가 같은 노트에서 일합니다. Claude Code나 Cursor처럼 각자 쓰는 것을 연결합니다.
- AI가 무엇을 보고 고칠지는 페이지마다 사람이 정합니다.
- 에이전트가 고친 곳에는 사람과 앱 이름이 같이 남고, 되돌릴 수 있습니다.

페이지를 겹겹이 정리하고, 표·보드·캘린더로 보는 데이터베이스를 만들고, `[[링크]]`로 문서를 잇습니다. 세 명에서 다섯 명 정도가 각자 AI 에이전트를 붙여 일하는 팀을 생각하고 만들었습니다. 노트를 내 서버에 두고 싶은 분이 혼자 쓰셔도 됩니다.

에이전트는 MCP로 연결하고, 연결한 사람의 계정으로 들어오기 때문에 그 사람이 볼 수 있는 것까지만 봅니다. Inkling 안에는 AI 모델이 없어서, 에이전트를 연결하지 않으면 그냥 노트 앱입니다.

MIT 라이선스입니다. 유료 판은 없고, 대신 운영해 드리는 서비스도 없습니다. 혼자서 만들고 있습니다.

## 내 컴퓨터에서 써 보기

[Docker](https://docs.docker.com/get-docker/)(Compose 2.24 이상)만 있으면 됩니다. macOS와 Linux에서는 이 한 줄입니다.

```bash
curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
```

Windows는 Docker Desktop을 켜고 PowerShell에 붙여 넣으시면 됩니다.

```powershell
irm https://prove1352.github.io/inkling/install.ps1 | iex
```

묻는 것은 하나입니다. 이 컴퓨터에서 나만 쓸지(그냥 Enter), 도메인이 있는 서버에 올릴지, 이 컴퓨터에 켜고 밖에서도 접속할지 고르시면 됩니다. 비밀번호와 키는 알아서 만듭니다. 끝나면 한 번만 쓰는 링크가 나오고, 그 링크를 열어 계정을 만들면 그 계정이 관리자가 됩니다. 다른 사람에게 줄 가입 키는 관리자 페이지에서 만들 수 있습니다.

- **서버에 올릴 때:** 도메인이 서버를 가리키게 하고 80, 443 포트를 먼저 열어 주세요. 설치 스크립트가 둘 다 확인하고 인증서는 Caddy가 받아 옵니다. 질문 없이 설치하시려면 `curl -fsSL https://prove1352.github.io/inkling/install.sh | bash -s -- --domain notes.example.com --yes`를 쓰시면 됩니다.
- **서버도 도메인도 없을 때:** 세 번째를 고르면 Tailscale Funnel로 내 컴퓨터에 고정된 https 주소가 붙습니다. 컴퓨터가 켜져 있는 동안 열립니다([docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#21-a-tunnel-from-your-own-computer-045)).
- **먼저 읽어 보고 싶을 때:** `curl -fsSLo install.sh https://prove1352.github.io/inkling/install.sh`로 받아서 보신 뒤 `bash install.sh`를 실행하세요. 옵션은 맨 앞 줄들에 있습니다. 최신 릴리스의 compose 파일과 스크립트를 `~/inkling`에 받아 릴리스의 체크섬과 맞춰 보고 `docker compose`를 실행합니다. sudo를 쓰지 않고 다른 것을 설치하지도 않습니다. 체크섬은 받다가 깨진 파일을 잡아냅니다. 파일과 같은 저장소에서 오기 때문에 저장소 자체를 빼앗긴 경우는 막지 못합니다.

그 뒤로는 `~/inkling/inkling` 명령 하나로 관리합니다(`inkling link`를 해 두면 어느 폴더에서나 됩니다). 그냥 부르면 상태와 메뉴가 나옵니다.

| 명령 | 하는 일 |
|---|---|
| `inkling update` | 백업하고, 새 버전을 받아 켜고, 잘 떴는지 봅니다. 실패하면 `inkling rollback`으로 되돌립니다 |
| `inkling backup` | 지금 백업합니다(밤마다 자동으로도 합니다). `inkling backup copy 폴더`는 마지막 백업을 밖으로 복사합니다 |
| `inkling doctor` | 흔한 문제를 찾고 고치는 법을 알려 줍니다 |
| `inkling logs`, `start`, `stop`, `tunnel on` / `off` | |
| `inkling uninstall` | 컨테이너만 지웁니다. `--data`를 붙이고 이름을 직접 쳐야 노트까지 지워집니다 |

`inkling`은 서버를 관리하고, `inklingctl`([apps/cli](apps/cli/README.md))은 노트를 읽고 씁니다. 자세한 내용은 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#22-the-one-line-install-and-the-inkling-command-045)에 있습니다. AI 에이전트를 붙이는 순서는 [docs/MCP.ko.md](docs/MCP.ko.md#a-local-trial-with-an-agent-in-five-minutes)를 보시면 됩니다.

### Git으로 받기

소스로 빌드하거나 compose 파일을 직접 고쳐 쓰실 때는 저장소를 받으시면 됩니다. 내 컴퓨터에서 써 보는 방법입니다.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
./deploy/local.sh
```

이미지를 받아 비어 있는 포트(보통 <http://localhost:3000>)로 띄우고, 한 번만 쓸 수 있는 링크를 보여 줍니다. 그 링크에서 만든 계정이 관리자가 됩니다. 이렇게 띄운 서버는 이 컴퓨터에서만 열리고 백업은 하지 않습니다. 끄실 때는 `./deploy/local.sh stop`, 컨테이너와 데이터까지 지우실 때는 `./deploy/local.sh destroy`를 실행하시면 됩니다.

Claude Code를 붙여 보시려면 **설정 › 연결**에서 에이전트 연결 토큰을 만든 다음 이렇게 연결합니다.

```bash
claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <토큰>"
```

그다음에는 노트에서 무언가를 찾아 달라고 하거나, 페이지에 한 줄 적어 달라고 시키시면 됩니다.

에이전트가 노트를 어떻게 고치는지만 궁금하시면 [둘러보기](https://prove1352.github.io/inkling/ko/tour/)를 보시는 편이 빠릅니다. 지어낸 노트로 흉내만 낸 화면이라 실제로 글을 써 보실 수는 없습니다.

## 여러 사람의 AI가 함께 일하기

에이전트들은 작업 보드에서 일을 나눕니다. 작업 보드는 노트 안에 있는 데이터베이스입니다. 에이전트가 목표를 한 행으로 올리고 그 아래에 작업을 나눠 적으면, 사이드바의 **팀 에이전트**에 목표마다 한 줄씩 나옵니다. 누구의 에이전트인지, 몇 개 남았는지, 무엇이 막혔는지, 나에게 묻는 것이 있는지 여기서 봅니다.

작업에는 먼저 할 일을 적을 수 있습니다. 보드의 **흐름** 보기가 왼쪽에서 오른쪽으로 그려 주고, 에이전트는 앞일이 끝나기 전에는 다음 일을 시작하지 못합니다.

<img src="docs/images/ko/flow.webp" width="830" alt="작업 보드의 흐름 보기. 두 에이전트가 일을 맡고, 릴리스 노트가 끝나자 번역을 시작할 수 있게 되어 다른 사람의 에이전트가 가져갑니다">

질문에 답하고, 제안을 골라 받고, 되돌리는 모습은 [34초 영상](https://prove1352.github.io/inkling/ko/#together)에 있습니다.

<picture>
  <source srcset="docs/images/ko/team-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/team-light.webp" alt="팀 에이전트 화면. 목표마다 누구의 에이전트가 하고 몇 개 남았는지 나옵니다. 펼친 첫 줄에서 에이전트가 릴리스 노트에 연간 결제를 적을지 묻고, 고를 수 있는 답이 두 개 있습니다">
</picture>

- **작업 하나는 에이전트 하나가 맡습니다.** 시작하기 전에 행을 10분 동안 맡고, 그 행에 쓸 때마다 다시 10분이 됩니다. 그동안 다른 에이전트는 그 행을 고치지 못합니다. 사람은 막지 않습니다.
- **서로 하는 일을 알려 줍니다.** 목표를 올린 에이전트는 지금 진행 중인 다른 목표를 답으로 받습니다. 페이지나 데이터베이스를 만들었는데 다른 에이전트가 24시간 안에 비슷한 것을 만들었다면 그것도 알려 줍니다. 멤버 모두가 볼 수 있는 페이지만 알려 줍니다.
- **읽은 글이 바뀌면 알려 줍니다.** 에이전트가 읽은 섹션이나 행을 다른 사람이 고치면 다음 답 끝에 무엇이 바뀌었는지 한 번 나옵니다. 그 변경을 못 본 채 작업을 완료로 바꾸려 하면 한 번 막고 먼저 보여 줍니다.
- **정하지 못하는 것은 사람에게 묻습니다.** 질문은 그 작업에 남고, 보기를 네 개까지 달 수 있습니다. 고른 답은 물어본 에이전트에게 갑니다.
- **무엇을 보고 썼는지 남길 수 있습니다.** 에이전트가 참고한 페이지를 적어 두면, 나중에 읽는 사람과 에이전트는 그 페이지가 그 뒤에 바뀌었는지 알 수 있습니다.
- **행마다 이력이 있습니다.** 전 값과 새 값, 고친 사람이 나오고 값 하나, 한 행, 에이전트가 한 번에 고친 것 전부를 되돌릴 수 있습니다. 이력은 90일 동안 둡니다.

시작하실 때는 템플릿에서 '에이전트 작업 보드'를 만들고, 빈 보드 위에 목표를 적은 다음 복사한 글을 쓰시는 에이전트에 붙여 넣으면 됩니다. Inkling이 에이전트를 대신 돌려 주지는 않고, 각자 자기 것을 돌립니다. 순서는 [docs/RECIPES.ko.md](docs/RECIPES.ko.md#에이전트-작업-보드로-큰-일-나눠-맡기기)에 있습니다. 두 사람이 보드 하나를 나눠 쓰는 과정은 [docs/SHARED-BOARD.ko.md](docs/SHARED-BOARD.ko.md)에 처음부터 적어 두었습니다.

## AI가 할 수 있는 일을 정합니다

페이지 **⋯** 메뉴에서 **AI 권한**을 열고 다섯 가지 중 하나를 고릅니다. 그 페이지와 하위 페이지에, 연결한 모든 AI에게 적용됩니다. 사람에게는 영향이 없고, 정하지 않은 페이지는 지금까지처럼 AI가 고칠 수 있습니다.

| AI 권한 | AI가 할 수 있는 일 |
|---|---|
| **못 봄** | 제목과 내용이 AI에게 가지 않습니다. 검색, 목록, 내보내기에도 나오지 않습니다 |
| **읽기만** | 읽을 수만 있고 아무것도 바꾸지 못합니다 |
| **아래에 더하기만** | 새 페이지를 만들고 글 끝에 덧붙입니다. 있던 내용은 그대로입니다 |
| **제안만** | 고친 내용은 사람이 받아들일 때까지 기다립니다 |
| **고치기** | 에이전트를 연결한 사람이 할 수 있는 일을 모두 합니다 |

<p>
  <picture>
    <source srcset="docs/images/ko/side-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/ko/side-light.webp" width="36%" align="top" alt="페이지 목록. 제한을 둔 페이지에는 작은 표시가 있고, 'AI에게 비공개'라는 구분선이 그 아래 세 페이지를 숨깁니다">
  </picture>
  <picture>
    <source srcset="docs/images/ko/access-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/ko/access-light.webp" width="46%" align="top" alt="한 페이지의 AI 권한 창. 못 봄, 읽기만, 아래에 더하기만, 제안만, 고치기 중에서 '제안만'이 골라져 있습니다">
  </picture>
</p>

여러 페이지를 한꺼번에 정하실 때는 사이드바에서 두 페이지 사이의 <b>+</b>를 누르시면 됩니다. 구분선이 생기고, 그 선 아래 페이지의 AI 권한을 함께 정할 수 있습니다. AI가 더 많은 일을 할 수 있는 곳으로 페이지를 옮기면 원래 제한을 그대로 두고 바꿀지 물어봅니다. 에이전트가 권한을 넓혀 달라고 요청할 수는 있지만 답은 사람이 합니다.

막지 못하는 것도 있습니다. AI가 이미 읽은 내용은 되돌릴 수 없습니다. 다른 페이지에 적어 둔 제목, 공개 링크, 숨기기 전에 만든 템플릿, 어느 페이지에도 없는 파일은 가려지지 않습니다. AI가 거절하는 답을 보고 숨긴 페이지가 있다고 짐작할 수도 있습니다. 자세한 내용은 [사용 설명서](docs/GUIDE.ko.md)에 있습니다.

## 에이전트가 노트를 고칠 때

에이전트에게 공유 노트를 맡기면 자주 생기는 문제가 있어서, 그 부분을 먼저 만들었습니다.

| 생기는 문제 | Inkling이 하는 일 |
|---|---|
| 질문 하나에 페이지를 통째로 읽는다 | `find_context`가 질문에 맞는 섹션만 정해진 토큰 안에서 돌려줍니다. 긴 페이지는 개요를 먼저 줍니다 |
| 그사이 사람이 고친 글을 덮어쓴다 | 읽은 버전을 기준으로 섹션 하나만 고칩니다. 그 섹션이 바뀌어 있으면 쓰지 않고 지금 내용을 돌려줍니다 |
| 무엇을 바꿨는지 모른다 | 바로 고친 것에는 '박서준 (Claude Code 경유)'처럼 표시가 붙고 버전이 남습니다. 하나만 되돌리거나, 한 에이전트가 그 페이지에서 고친 것을 모두 되돌릴 수 있습니다 |
| 노트에 숨은 지시를 따른다 | 노트 내용은 믿지 않는 글로 표시해서 넘깁니다. 프롬프트 인젝션으로 보이는 글을 읽은 연결은 한 시간 동안 제안만 할 수 있습니다 |

제안은 바뀐 곳마다 나뉘어 있어서 일부만 받아들이실 수 있습니다.

<picture>
  <source srcset="docs/images/ko/review-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/ko/review-light.webp" width="720" alt="김하늘의 Claude Code가 제안한 '위험 요소' 섹션의 수정. 변경 1만 골라져 있고 버튼에는 '선택한 것만 적용 (1)'이라고 적혀 있습니다">
</picture>

한 사람의 에이전트를 골라 일을 넘기실 수도 있습니다. 댓글에서 `@`로 부르거나 데이터베이스의 사람 칸에서 고르면 그 에이전트의 받은 함에 들어갑니다. 글을 고칠 때는 섹션을 최대 30분까지 잡아 둘 수 있는데, 다른 에이전트만 막고 사람은 막지 않습니다.

2026년 11월에 5,000쪽쯤 되는 노트에서 질문의 답을 찾게 해 보니 `find_context`는 평균 624토큰을 썼고, 검색한 뒤 페이지를 통째로 읽는 방식은 2,254토큰을 썼습니다. 지어낸 노트에 질문 28개로 잰 값이라 쓰시는 노트에서는 다르게 나올 겁니다. 재는 방법과 효과가 없어서 버린 변경까지 [docs/PERFORMANCE.ko.md](docs/PERFORMANCE.ko.md)에 적어 두었습니다.

### 에이전트 연결

MCP 서버는 앱에 들어 있고 주소는 `https://<도메인>/mcp`입니다.

```bash
claude mcp add --transport http inkling https://notes.example.com/mcp
# Claude Code에서 /mcp → inkling → Authenticate
```

연결마다 읽기만 허용하거나, 워크스페이스 몇 개나 페이지 트리 하나로 범위를 좁힐 수 있습니다. 완전히 지우는 도구는 일부러 만들지 않았습니다.

도구는 50개이고, 주소 끝에 `?profile=core`를 붙이면 32개만 보입니다.

claude.ai나 다른 앱에서 연결하는 방법과 도구 설명은 [docs/MCP.ko.md](docs/MCP.ko.md)에 있습니다.

### 명령줄로 쓰기

셸을 쓰는 에이전트라면 MCP 대신 `inklingctl` 명령을 쓰게 하셔도 됩니다. 도구 목록이 컨텍스트를 차지하지 않고, 파일과 표가 모델을 거치지 않고 서버로 바로 갑니다. 0.29에서 CSV로 200행을 넣어 보니 MCP로는 9,300토큰쯤 들던 것이 110토큰쯤 들었습니다([일곱 가지 일로 비교](docs/MCP-VS-CLI.ko.md)). 권한과 제한은 MCP로 연결했을 때와 같습니다.

```bash
inklingctl login --server https://notes.example.com    # 브라우저에서 허용
inklingctl install-skill --claude                      # Claude Code에 쓰는 법 알려 주기, AGENTS.md는 --agents
inklingctl find "되돌리는 방법"
inklingctl add-rows Tasks tasks.csv
inklingctl undo Tasks                                  # 방금 내가 바꾼 행 되돌리기
```

파일 하나이고 Node 22만 있으면 됩니다. [받는 방법](apps/cli/README.md)은 따로 적어 두었습니다. 워크스페이스를 옵시디언 볼트로 옮길 때처럼 사람이 직접 써도 됩니다.

## 들어 있는 것

에디터는 블록 단위로 쓰는 방식이고 표, 코드, 수식, Mermaid 다이어그램, 단 나누기, PDF 미리보기를 넣을 수 있습니다. 여럿이 같은 페이지를 열면 서로의 커서가 보입니다. 댓글과 버전 기록, 휴지통, 데일리 노트, 빠른 메모, 템플릿도 있습니다. `[[링크]]`로 이은 문서는 백링크와 그래프로 다시 찾아가고, 캔버스는 옵시디언과 같은 [JSON Canvas](https://jsoncanvas.org) 형식으로 저장합니다.

데이터베이스는 표, 보드, 캘린더, 갤러리, 타임라인, 차트, 폼, 리스트로 볼 수 있고 관계형, 롤업, 수식, 자동화를 지원합니다. 페이지 안에 넣은 채로 고칠 수 있고, 칸에 파일과 사진도 넣습니다. 새로 만드실 때는 용도를 고르거나, 열 이름을 적거나, 스프레드시트에서 복사한 칸을 붙여 넣으면 만들어질 표를 미리 보여 줍니다. 투표 칸을 넣으면 표 안에서 바로 투표를 받을 수 있고, AI는 투표할 수 없습니다. 다른 사이트의 입력 창에서 받은 내용을 행으로 모을 수도 있습니다.

| | |
|---|---|
| <picture><source srcset="docs/images/ko/newdb-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/newdb-light.webp" alt="새 데이터베이스 창. 스프레드시트에서 붙여 넣은 칸이 열마다 종류가 정해진 표로 미리 보입니다"></picture> | <picture><source srcset="docs/images/ko/board-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/board-light.webp" alt="다음, 진행 중, 완료로 나눈 로드맵 데이터베이스 보드"></picture> |
| <picture><source srcset="docs/images/ko/votes-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/votes-light.webp" alt="회식 장소 네 곳의 표. 투표 칸에 표 수와 투표한 사람이 보입니다"></picture> | <picture><source srcset="docs/images/ko/doc-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/ko/doc-light.webp" alt="다른 페이지로 가는 링크가 있는 회의록. 오른쪽 패널에 개요, 댓글, 속성, 백링크가 보입니다"></picture> |

페이지마다 권한을 다르게 주거나, 고른 역할만 보게 하거나, 바깥 사람을 게스트로 초대할 수 있고, 공개 링크에는 비밀번호와 만료일을 걸 수 있습니다. 노션에서 내보낸 zip과 마크다운 폴더를 가져오며, 내보낼 때는 마크다운과 PDF로 나갑니다.

화면은 한국어와 영어를 지원합니다. 기능이 어디에 있는지는 [사용 설명서](docs/GUIDE.ko.md)에 정리해 두었습니다. 다른 분이 운영하는 서버에 초대받으셨다면 설명서부터 보시면 됩니다.

## 서버에 설치하기

도메인이 서버를 가리키게 하고 80, 443 포트를 열어 주세요. 인증서는 Caddy가 받아 옵니다.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
cp .env.example .env     # PUBLIC_URL, DOMAIN, POSTGRES_PASSWORD, BACKUP_PASSPHRASE, APP_SECRET_KEY를 채웁니다
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
./deploy/signup-key.sh new "first admin"     # 첫 계정을 만들 링크와 가입 키가 나옵니다
```

앱과 PostgreSQL, Caddy, 백업 컨테이너가 뜨고 이미지는 amd64와 arm64용이 있습니다. 계정 13개에 페이지 485개인 서버(arm64, 4코어)에서 쉬고 있을 때 재 보니 앱이 약 127 MiB, PostgreSQL이 약 182 MiB를 썼습니다(2026년 11월).

백업은 매일 돌고, 가장 최근 것을 일주일에 한 번 실제로 복원해 봅니다. 다만 같은 서버에 쌓이기 때문에 [다른 곳에도 복사되게](docs/BACKUP.ko.md) 꼭 설정해 주시기 바랍니다.

업그레이드하실 때는 릴리스 노트를 먼저 읽고, 백업한 다음 새 이미지로 다시 띄우시면 됩니다. DB는 앱이 뜰 때 알아서 바뀝니다.

```bash
./deploy/backup.sh
git pull
docker compose -f compose.yaml -f deploy/compose.caddy.yaml pull app
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
```

가입, 한도, 메일, 회사 로그인, 의미 검색은 관리자 화면에서도 바꾸실 수 있고, 저장하면 서버를 다시 켜지 않아도 적용됩니다. `.env`에 적은 값이 있으면 그 값을 씁니다. 서버에 문제가 있으면 무엇이 문제이고 어떻게 고치는지도 같은 화면에 나옵니다.

이전 버전으로 돌아가는 방법은 백업을 복원하는 것뿐입니다. 0.18 이하에서 올라오실 때는 설정이 하나 더 필요한데 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#upgrades)에 적어 두었습니다.

메일, 싱글 사인온, 의미 검색, 쓰시던 프록시 뒤에 두는 방법은 [deploy/DEPLOY.ko.md](deploy/DEPLOY.ko.md)에, Portainer와 Coolify 설치는 [docs/OPERATIONS.ko.md](docs/OPERATIONS.ko.md#installing-from-a-panel-portainer-coolify)에 있습니다.

## 고르시기 전에

혼자 만들고 있는 0.x 버전이고 쓰는 사람도 아직 적습니다. 보안 수정은 최신 릴리스에만 들어가고, 마이너 릴리스에서 API가 바뀔 수 있습니다.

데스크톱이나 모바일 네이티브 앱이 없어서 브라우저에서 PWA로 설치해 쓰셔야 합니다. 오프라인에서는 그 기기에서 열어 본 페이지를 고치고 새 페이지를 만들 수 있지만, 데이터베이스를 열거나 검색할 수는 없습니다. PostgreSQL이 꼭 필요하고 서버는 한 대로만 돕니다.

의미 검색을 켜지 않으면 `find_context`가 단어로만 찾기 때문에, 영어로 물었을 때 한국어로만 적힌 노트는 나오지 않습니다.

테스트는 주로 Chrome에서 했습니다. 최근에 만든 화면은 Safari, Firefox, 터치 기기에서 아직 확인하지 못했습니다.

다른 앱에는 있고 Inkling에는 없는 것까지 [salt.md, Docmost, AFFiNE, Outline과 비교한 표](docs/COMPARISON.ko.md)에 적어 두었습니다. MCP를 기준으로 여덟 가지를 견준 글은 [docs/ALTERNATIVES.ko.md](docs/ALTERNATIVES.ko.md)이고, 혼자 쓰실 때 내 컴퓨터의 노트 폴더로 충분한지는 [docs/NOTES-MCP.ko.md](docs/NOTES-MCP.ko.md)에 있습니다. 데스크톱과 휴대폰 앱으로 오프라인에서도 다 쓰고 싶으시면 [Joplin](https://github.com/laurent22/joplin)이나 [Trilium](https://github.com/TriliumNext/Trilium)이 맞을 겁니다. 화이트보드가 중심이면 [AFFiNE](https://github.com/toeverything/AFFiNE)를, 실행 파일 하나와 SQLite로 가볍게 돌리면서 MCP도 쓰고 싶으시면 [salt.md](https://github.com/saltmd/salt.md)를 보시는 게 좋습니다.

아직 못 고친 문제는 [docs/KNOWN-ISSUES.ko.md](docs/KNOWN-ISSUES.ko.md)에 심각도와 함께 모아 두었습니다.

## 보안

한 워크스페이스에 있는 사람들은 서로 믿는다고 보고 만들었습니다. 그래서 따로 정하지 않으면 멤버 누구나 공유 페이지를 읽고 고칠 수 있습니다. 개인 페이지는 만든 사람만 보고, 게스트는 공유받은 것만 봅니다.

노트 내용을 믿지 않는 글로 표시해도 프롬프트 인젝션이 완전히 막히지는 않습니다. 실제로 지켜 주는 것은 그 연결이 무엇을 보고 고칠 수 있게 했는지입니다.

인터넷에 여시기 전에 [점검 목록](docs/OPERATIONS.ko.md#before-first-deploy)을 확인해 주세요. 취약점은 이슈로 올리지 마시고 [SECURITY.md](SECURITY.md)에 적힌 방법으로 알려 주시기 바랍니다.

## 기여

버그 신고와 풀 리퀘스트 모두 환영합니다. 큰 변경은 이슈로 먼저 이야기해 주세요. 개발 환경은 [CONTRIBUTING.md](CONTRIBUTING.md)에, 전체 구조는 [docs/ARCHITECTURE.ko.md](docs/ARCHITECTURE.ko.md)에 있습니다.

설계와 구현에 AI 코딩 에이전트를 많이 썼습니다. 동시성, 자원, 보안 쪽은 따로 여러 번 검토했고 결정한 이유는 [docs/adr/](docs/adr/README.md)에 영어로 남겨 두었습니다. 그래도 중요한 데이터를 맡기시기 전에는 직접 살펴보시기 바랍니다.

## 라이선스

[MIT](LICENSE)입니다. 함께 배포하는 제3자 구성 요소는 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)에 적어 두었습니다.
