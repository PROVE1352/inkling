# Inkling과 Docmost, AFFiNE, Outline, salt.md 비교

English: [COMPARISON.md](COMPARISON.md).

로컬이나 팀 서버에 직접 띄워 쓰는 오픈소스 노션 대안 다섯 가지를 비교했습니다. 대상은 Inkling, salt.md, Docmost, AFFiNE, Outline입니다. Inkling 개발자가 작성한 글이므로 중요한 항목은 원문에서 직접 확인해 주세요. 다른 앱의 칸에는 모두 공식 사이트나 저장소 링크를 달았으며, 2026-12-31에 다시 확인한 내용입니다. 기준 버전은 salt.md 1.1.11, Docmost 0.99.0, AFFiNE 0.27.5, Outline 1.14.1, Inkling 0.47입니다. `-`는 공식 자료에서 확인하지 못했다는 뜻이며, 해당 기능이 없다는 의미는 아닙니다.

틀렸거나 오래된 내용이 있으면 이슈로 알려 주세요.

<a id="where-inkling-is-weaker"></a>
## Inkling이 부족한 점

- 1인 개발 중인 0.x 버전이며 사용자 수도 아직 적습니다.
- 네이티브 앱이 없습니다. AFFiNE은 5개 운영체제에, Outline은 macOS와 Windows에 앱이 있고, salt.md는 macOS와 Linux용 데스크톱 창을 제공합니다.
- 오프라인에서는 해당 기기에서 열어 본 페이지와 캔버스를 편집하거나 새 페이지를 만들 수 있습니다. 데이터베이스 열람, 새 캔버스 생성, 검색은 지원하지 않습니다. AFFiNE 데스크톱 앱은 문서를 기기에 저장해 오프라인에서 동작합니다.
- PostgreSQL이 필요합니다. salt.md는 실행 파일 하나와 SQLite 파일 하나로 동작합니다.
- 가져오기 형식이 제한적입니다. Confluence와 Word 파일은 지원하지 않습니다. Outline은 Word를 지원하고 Confluence는 라이선스가 있으면 가져올 수 있습니다. Docmost는 유료 버전에서 둘 다 지원합니다.
- 화이트보드 중심의 앱이 아닙니다. 캔버스에 카드와 선을 배치해 JSON Canvas 형식으로 저장하며, 공개 링크 공유는 지원하지 않습니다.
- 지원하는 UI 언어가 2개뿐입니다.
- 테스트는 주로 Chrome에서 진행했습니다.

<a id="side-by-side"></a>
## 한눈에 비교

| | Inkling | salt.md | Docmost | AFFiNE | Outline |
|---|---|---|---|---|---|
| 라이선스 | [MIT](../LICENSE), 유료 버전 없음 | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/v1.1.11/LICENSE) | [AGPL-3.0, 유료 기능은 별도 라이선스](https://github.com/docmost/docmost/blob/v0.99.0/README.md#license), [멤버 2명까지는 무료](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [MIT, 서버 코드는 엔터프라이즈 라이선스](https://github.com/toeverything/AFFiNE/blob/v0.27.5/LICENSE), [Community Edition은 무료 설치 가능](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md#self-host) | [BSL 1.1, 2030-12-22부터 Apache 2.0](https://github.com/outline/outline/blob/v1.14.1/LICENSE) |
| 필요한 구성 | 앱, PostgreSQL (단일 프로세스) | [실행 파일 하나, SQLite 파일 하나](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#under-the-hood) | [앱, PostgreSQL, Redis](https://github.com/docmost/docmost/blob/v0.99.0/docker-compose.yml) | [앱, pgvector 포함 PostgreSQL, Redis](https://github.com/toeverything/AFFiNE/blob/v0.27.5/.docker/selfhost/compose.yml) | [앱, PostgreSQL, Redis, 외부 인증 제공자](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) |
| 네이티브 앱 | 없음. 브라우저에서 PWA 설치 | [macOS·Linux용 데스크톱 창](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/desktop-app.md), 브라우저 설치 | - | [Windows, macOS, Linux, iOS, Android](https://affine.pro/download) | [macOS, Windows](https://www.getoutline.com/download) |
| 오프라인 지원 | 해당 기기에서 열어 본 페이지 편집 및 새 페이지 생성([자세히](GUIDE.ko.md#오프라인에서-쓰기)) | [앱은 열리지만 페이지는 표시 안 됨](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/interface.md#installed-as-an-app) | - | [데스크톱 앱이 문서를 기기에 저장해 오프라인 동작](https://affine.pro/download) | - |
| 데이터베이스 뷰 | 표, 보드, 캘린더, 갤러리, 타임라인, 차트, 폼, 리스트 | [표, 보드, 리스트, 갤러리, 캘린더, 타임라인, 폼](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#a-whole-workspace) | [표, 칸반, 캘린더, 타임라인(유료)](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [표, 칸반, 캘린더](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts) | - |
| 페이지 간 링크 | `[[`, 백링크, 그래프 | [`@`나 `[[`](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md), [백링크, 그래프](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md) | [`@` 멘션](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features), [백링크](https://github.com/docmost/docmost/blob/v0.99.0/apps/client/src/features/page-details/components/backlinks-list.tsx) | [`@`나 `[[`](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/widgets/linked-doc/src/widget.ts), [백링크](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [`[[`](https://github.com/outline/outline/blob/v1.14.1/app/editor/extensions/DocumentMenu.tsx), [백링크](https://github.com/outline/outline/blob/v1.14.1/app/scenes/Document/components/References.tsx) |
| 화이트보드·다이어그램 | [JSON Canvas](https://jsoncanvas.org) 캔버스, Mermaid | [Mermaid](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md) | [Excalidraw, draw.io, Mermaid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | [문서와 화이트보드 통합](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md) | [Mermaid](https://github.com/outline/outline/blob/v1.14.1/shared/editor/extensions/Mermaid.ts), [diagrams.net](https://github.com/outline/outline/blob/v1.14.1/plugins/diagrams/plugin.json) |
| MCP 서버 | 읽기와 쓰기, 무료 | [읽기와 쓰기, 무료](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#people-and-agents-in-the-same-place) | [읽기와 쓰기, Business·Enterprise 라이선스 필요](https://docmost.com/docs/user-guide/mcp), [멤버 2명까지는 무료 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [읽기와 검색. 쓰기 도구는 canary 빌드만 지원](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/plugins/copilot/mcp/provider.ts) | [읽기와 쓰기](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| AI 권한 제어 | 연결별 읽기 전용, 워크스페이스·페이지 트리 범위 제한. 페이지별 못 봄, 읽기만, 아래에 더하기만, 제안만, 고치기([자세히](GUIDE.ko.md#ai가-볼-수-있는-범위)) | [연결별 읽기 전용, 워크스페이스 범위 제한. 워크스페이스별 에이전트 금지 또는 로그인 연결만 허용](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/agent-access.md) | [연결별 읽기 전용. 워크스페이스에서 MCP 켜기·끄기와 허용 도구 선택](https://docmost.com/docs/user-guide/mcp) | - | [워크스페이스에서 MCP 켜기·끄기](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| 페이지별 권한 | 보기, 댓글, 편집, 전체. 멤버와 게스트 지원. 특정 역할만 열람 허용 가능([자세히](GUIDE.ko.md#정한-사람만-보는-페이지)) | [페이지가 아닌 워크스페이스 단위](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/permissions.md) | [유료](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [읽기, 댓글, 편집, 관리](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/models/common/role.ts) | [읽기, 읽기와 쓰기](https://github.com/outline/outline/blob/v1.14.1/server/policies/document.ts) |
| 가져오기 | 노션 zip, 마크다운, CSV, Excel | [노션 zip(이미지 제외), 마크다운, CSV](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/import-export.md) | [노션, 마크다운, HTML](https://docmost.com/docs/user-guide/import-export). [Confluence, Word, PDF는 유료](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [노션·옵시디언(실험 기능), 마크다운](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [노션, Word, HTML, 마크다운](https://docs.getoutline.com/s/guide/doc/import-data-D2ZvLqz411). [셀프호스팅 시 Confluence는 라이선스 필요](https://docs.getoutline.com/s/hosting/doc/business-enterprise-rv0715NxO3) |
| UI 언어 | 2개 | [5개](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md#language-and-time) | [12개 이상](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | - | [27개](https://github.com/outline/outline/blob/v1.14.1/shared/i18n/index.ts) |

<a id="which-one-to-look-at"></a>
## 이런 분께 맞습니다

- **salt.md**: 서버 구성을 최대한 단순하게 유지하고 싶고, 권한은 워크스페이스 단위로 충분한 경우
- **Docmost**: 다양한 형식을 가져올 위키가 필요하고, 데이터베이스와 MCP에 비용을 낼 수 있거나 2명 이하로 쓰는 경우
- **AFFiNE**: 화이트보드가 작업의 중심이거나 기기별 로컬 문서 저장이 필요한 경우
- **Outline**: 데스크톱 앱이 있는 팀 위키를 찾고 있고, 외부 인증 제공자를 이미 사용 중인 경우
- **Inkling**: 사람과 AI 에이전트가 같은 페이지에서 협업하고, 페이지마다 AI 권한을 세밀하게 정하고 싶은 경우

혼자 오프라인에서 쓰는 노트를 찾고 있다면 [Joplin](https://github.com/laurent22/joplin)이나 [Trilium](https://github.com/TriliumNext/Trilium)도 살펴보세요.

<a id="questions-and-answers"></a>
## 자주 묻는 질문

다른 앱에 대한 내용은 2026-12-31에 각 공식 페이지에서 확인했습니다.

**셀프호스팅 노션 대안 중 MCP 서버를 내장한 도구는 무엇인가요?** 표에 있는 다섯 도구 모두 지원합니다. Inkling, salt.md, Outline에서는 에이전트가 읽고 쓸 수 있습니다. Docmost는 Business나 Enterprise 라이선스가 필요하며, 멤버 2명까지는 무료 라이선스로 쓸 수 있습니다. AFFiNE은 정식 버전에서 읽기와 검색만 지원하고 쓰기 도구는 canary 빌드에만 있습니다. AppFlowy, Qotion, tela까지 포함한 여덟 가지 MCP 비교는 [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md)를 참고하세요.

**여러 사람의 AI가 같은 노트에서 일하면 서로 덮어쓰지 않나요?** Inkling에서 에이전트는 읽은 버전을 기준으로 섹션 하나만 수정합니다. 그사이 다른 누군가가 해당 섹션을 바꿨다면 쓰기를 거절하고 최신 본문을 돌려줍니다. 데이터베이스에서는 행을 점유한 뒤 작업하며, 점유 중에는 다른 에이전트가 그 행을 수정하지 못합니다. 사람의 편집은 막지 않습니다. 에이전트가 읽은 내용이 바뀌면 다음 응답 끝에서 안내하며, 목표를 등록한 에이전트에게는 진행 중인 다른 목표도 함께 알려 줍니다([자세히](RECIPES.ko.md#에이전트-작업-보드로-큰-일-나눠-맡기기)). 다른 앱의 동시 편집 처리 방식은 비교하지 못했습니다.

**특정 페이지를 AI가 못 보게 할 수 있나요?** Inkling에서는 페이지마다 못 봄, 읽기만, 아래에 더하기만, 제안만, 고치기 중 하나를 고릅니다([자세히](GUIDE.ko.md#ai가-볼-수-있는-범위)). 다만 AI가 이미 읽은 내용은 되돌릴 수 없습니다. salt.md는 워크스페이스 단위로 설정하고, Outline은 워크스페이스에서 MCP를 켜고 끕니다.

**AI가 무엇을 고쳤는지 확인하고 되돌릴 수 있나요?** Inkling에서는 수정 내역에 사용자와 앱 이름이 함께 남습니다. 항목 하나만 되돌리거나, 특정 에이전트가 그 페이지에서 바꾼 내역 전체를 되돌릴 수 있습니다. 데이터베이스 행에는 이전 값과 새 값이 모두 기록됩니다. Docmost는 [0.99부터 유료 버전에서](https://github.com/docmost/docmost/releases/tag/v0.99.0) AI가 수정한 페이지 버전을 표시합니다.

**옵시디언 대신 쓸 수 있나요?** 브라우저에서 협업하는 팀이라면 가능합니다. `[[링크]]`, 백링크, 그래프, JSON Canvas 형식의 캔버스를 지원하고 마크다운 폴더를 가져올 수 있습니다. 옵시디언은 노트를 기기 폴더에 [마크다운 파일로](https://obsidian.md/help/data-storage) 저장해 서버가 필요 없습니다. Inkling은 PostgreSQL에 저장하고 마크다운으로 내보냅니다. 혼자 쓴다면 옵시디언이 손이 덜 갑니다.

**노션에서 옮겨 올 수 있나요?** 노션에서 'Markdown & CSV'로 내보낸 zip 파일을 그대로 올리면 됩니다. 페이지, 데이터베이스, 이미지, 파일이 함께 들어오며 찾지 못한 링크는 목록으로 안내합니다.

**오프라인에서는 어느 앱이 낫나요?** AFFiNE 데스크톱 앱은 문서를 기기에 저장해 인터넷 없이도 모두 읽고 편집할 수 있습니다. Inkling에서는 해당 기기에서 열어 본 페이지를 편집하고 새 페이지를 만들 수 있지만, 데이터베이스 열람과 검색은 지원하지 않습니다.
