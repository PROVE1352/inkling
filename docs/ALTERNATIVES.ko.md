# 내 컴퓨터에 설치하는 노션 대안 비교: AI(MCP) 연결까지

English: [ALTERNATIVES.md](ALTERNATIVES.md).

노션처럼 쓰되 노트는 내 컴퓨터나 내 서버에 두고 싶은 분, 거기에 Claude나 Cursor 같은 AI도 붙이고 싶은 분을 위한 글입니다(이런 방식을 셀프호스팅이라고도 합니다). 설치해서 쓰는 여덟 가지를 비교했습니다. 2026년 12월 31일에 각 프로젝트의 공식 문서, 저장소, 가격 페이지를 읽었고 칸마다 근거를 링크했습니다. 앱, 오프라인, 가져오기, 페이지별 권한, 다이어그램까지 보시려면 이 가운데 다섯 가지를 더 자세히 견준 [COMPARISON.ko.md](COMPARISON.ko.md)를 보세요.

먼저 밝혀 둘 것이 두 가지 있습니다. 이 글은 여덟 가지 중 하나인 Inkling을 만드는 사람이 썼습니다. 그리고 직접 돌려 본 것은 Inkling뿐이고 나머지는 설치하지 않고 글로만 확인했습니다. 그래서 빠르다거나 쓰기 편하다는 이야기는 적지 않았습니다.

여기 있는 것은 모두 서버를 띄우고 브라우저나 앱으로 접속해 씁니다. 노트는 설치한 컴퓨터나 서버에 저장됩니다. AI를 연결하면 AI가 읽은 부분은 그 AI를 만든 회사로 갑니다.

<a id="short-answer"></a>
## 먼저 결론

- **무료로 설치해도 AI가 MCP로 읽고 쓸 수 있는 것:** Inkling, Outline, Qotion, salt.md, tela
- **읽기만 되는 것:** AFFiNE. AI 기능을 켜야 하고, 쓰기 도구는 개발 버전에만 있습니다.
- **MCP를 쓰려면 라이선스가 필요한 것:** Docmost, AppFlowy. Docmost는 12월 31일부터 [멤버 2명까지 무료 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0)를 줍니다.
- **노션 같은 데이터베이스도 무료이고 AI가 다룰 수 있는 것:** Inkling, Qotion, salt.md
- **설치할 것이 가장 적은 것:** salt.md. 프로그램 하나와 SQLite 파일이 전부입니다.
- **오래됐고 쓰는 사람이 훨씬 많은 것:** AFFiNE, AppFlowy, Outline, Docmost. 이날 GitHub 별이 8만 3천, 8만 1천, 4만 1천, 2만 2천 개였습니다. Qotion, salt.md, tela, Inkling은 작고 새로운 프로젝트입니다.

혼자 컴퓨터 한 대에서 쓰신다면 이 가운데 어느 것도 필요 없을 수 있습니다. 옵시디언처럼 파일로 저장하는 앱이 더 간단합니다. [로컬 노트에 Claude 연결하기](NOTES-MCP.ko.md)에 방법을 적어 두었습니다.

<a id="mcp-license-and-what-you-have-to-run"></a>
## MCP, 라이선스, 설치에 필요한 것

| 이름 | 서버 라이선스 | 무료로 설치했을 때 MCP | AI가 접속하는 방법 | 무료판의 데이터베이스 | 띄워야 하는 것 |
|---|---|---|---|---|---|
| **AFFiNE** [0.27.5, 12월 26일](https://github.com/toeverything/AFFiNE/releases/tag/v0.27.5) | [대부분 MIT, 서버는 별도 라이선스](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE). [무료 Community Edition은 예외](https://github.com/toeverything/AFFiNE/blob/canary/packages/backend/server/LICENSE) | [AI 기능을 켜면 됨. 검색과 읽기만. 쓰기는 개발 버전에서만](https://affine.pro/mcp) | [앱마다 만드는 연결용 키. OAuth 로그인은 없음](https://affine.pro/mcp) | [표, 칸반, 캘린더](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts). [AI는 고칠 수 없음](https://affine.pro/mcp) | [서버, PostgreSQL, Redis](https://docs.affine.pro/self-host-affine/) |
| **AppFlowy** [서버 0.24.0, 12월 30일](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#release-notes) | [상용, 소스 비공개. 오픈 소스 서버는 보관 처리됨](https://github.com/AppFlowy-IO/AppFlowy-Cloud#readme) | [안 됨. One, Team, Enterprise 라이선스 필요](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docs/docker-compose.md#ai-apps-mcp) ([One은 월 6달러](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing)) | [OAuth](https://github.com/AppFlowy-IO/AppFlowy-Web/blob/main/doc/MCP.md) | [있음. 칸반 보드 포함](https://github.com/AppFlowy-IO/AppFlowy#readme) | [컨테이너 열두 개쯤. PostgreSQL, Redis, MinIO 포함](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docker-compose.yml) |
| **Docmost** [0.99.0, 12월 31일](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [AGPL-3.0, 유료판 따로 있음](https://docmost.com/docs/editions) | [라이선스 없이는 안 됨. Business나 Enterprise](https://docmost.com/docs/user-guide/mcp), 또는 [2명까지 무료인 Starter 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [OAuth 또는 API 키](https://docmost.com/docs/user-guide/mcp) | [Bases는 유료](https://github.com/docmost/docmost#paid-editions). [Starter 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0)에는 포함 | [앱, PostgreSQL, Redis](https://docmost.com/docs/installation) |
| **Inkling** [0.47.1, 12월 31일](https://github.com/PROVE1352/inkling/blob/main/CHANGELOG.md) | [MIT, 유료판 없음](https://github.com/PROVE1352/inkling/blob/main/LICENSE) | [됨. 도구 50개, 읽기와 쓰기](MCP.ko.md#할-수-있는-일-도구) | [OAuth](MCP.ko.md#claude-code) 또는 [토큰](MCP.ko.md#로그인을-못-하는-앱-에이전트-연결-토큰) | [표, 보드, 흐름, 캘린더, 갤러리, 타임라인, 차트, 폼, 리스트](GUIDE.ko.md#데이터베이스) | [앱, PostgreSQL](../deploy/DEPLOY.ko.md) |
| **Outline** [1.14.1, 12월 22일](https://github.com/outline/outline/releases/tag/v1.14.1) | [BSL 1.1. 경쟁 서비스로 파는 것은 금지, 2030-12-22에 Apache 2.0으로 바뀜](https://github.com/outline/outline/blob/main/LICENSE) | [됨. 설명서에 내 주소 뒤에 `/mcp`를 붙이라고 나옴](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL). [읽기와 쓰기](https://github.com/outline/outline/tree/main/server/mcp/tools). 단, [가격 페이지](https://www.getoutline.com/pricing)에는 클라우드 요금제에만 MCP가 적혀 있음 | [OAuth 또는 API 키](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) | [설명서에서 찾지 못함. 문서에 붙이는 속성은 유료](https://docs.getoutline.com/s/guide/doc/data-attributes-8nPrT7b6Qa) | [앱, PostgreSQL, Redis](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG), [로그인을 맡길 서비스나 메일 서버. 비밀번호 로그인은 없음](https://docs.getoutline.com/s/hosting/doc/authentication-7ViKRmRY5o) |
| **Qotion** [0.0.2, 12월 29일](https://github.com/fastestdevalive/qotion/releases/tag/v0.0.2) | [MIT](https://github.com/fastestdevalive/qotion/blob/main/LICENSE) | [됨. 읽기와 쓰기](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [OAuth 또는 API 토큰](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [표, 보드, 캘린더, 리스트](https://github.com/fastestdevalive/qotion#features) | [앱, PostgreSQL](https://github.com/fastestdevalive/qotion#architecture) |
| **salt.md** [1.1.11, 12월 12일](https://github.com/saltmd/salt.md/releases/tag/v1.1.11) | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/main/LICENSE) | [됨. 도구 33개, 읽기와 쓰기](https://salt.md/wiki/mcp-tools/) | [OAuth 또는 토큰](https://salt.md/wiki/agent-access/) | [표, 보드, 리스트, 갤러리, 캘린더, 타임라인, 폼](https://salt.md/wiki/views/) | [프로그램 하나와 SQLite 파일](https://salt.md/wiki/self-hosting/) |
| **tela** [0.12.6, 12월 21일](https://github.com/zcag/tela/releases/tag/v0.12.6) | [AGPL-3.0. 통합 로그인, 감사 기록, SCIM은 유료판](https://github.com/zcag/tela/blob/main/docs/licensing.md) | [됨. 읽기와 쓰기](https://github.com/zcag/tela#connect-your-agents-mcp) | [토큰. OAuth는 WorkOS를 설정하면 됨](https://github.com/zcag/tela#auth-mcp-oauth--federated-sign-in-optional) | [스프레드시트 페이지는 있고 데이터베이스는 없음. 그런 용도로는 노션을 권함](https://telawiki.com/compare/notion/) | [컨테이너 여러 개. PostgreSQL과 pgvector 포함](https://github.com/zcag/tela/blob/main/deploy/docker-compose.yml) |

<a id="appflowy-qotion-and-tela-moving-in-apps-limits"></a>
## AppFlowy, Qotion, tela: 옮겨 오기, 앱, 제한

이 셋은 [COMPARISON.ko.md](COMPARISON.ko.md)에 없어서 나머지 내용을 여기에 적습니다.

| 이름 | 여러 명이 한 페이지를 동시에 | 노션에서 가져오기 | 브라우저 말고 쓸 수 있는 앱 | 무료판의 제한 |
|---|---|---|---|---|
| **AppFlowy** | [됨](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) | 확인 못 함 | [데스크톱, 안드로이드, iOS](https://github.com/AppFlowy-IO/AppFlowy#user-installation). [내 서버에 연결하려면 유료](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing) | [사용자 1명, 게스트 3명](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) |
| **Qotion** | [됨](https://github.com/fastestdevalive/qotion#features) | [됨. 페이지는 내 AI 앱으로](https://github.com/fastestdevalive/qotion#quick-start), [데이터베이스는 명령줄로](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/import.md) | 확인 못 함. [웹 화면은 폰에 맞게 나옴](https://github.com/fastestdevalive/qotion#screenshots) | [두 번째 릴리스. 만든 이들도 아직 거친 데가 있다고 적어 둠](https://github.com/fastestdevalive/qotion/blob/main/CHANGELOG.md) |
| **tela** | [됨](https://github.com/zcag/tela#why-tela) | [Markdown 폴더. 안내서에 노션 이야기는 없음](https://github.com/zcag/tela/blob/main/backend/internal/api/import_guide.md) | 확인 못 함 | [통합 로그인, 감사 기록, SCIM은 키를 사야 함](https://github.com/zcag/tela/blob/main/docs/licensing.md) |

사람 수 제한이 있는 것이 둘 더 있습니다. 무료로 설치한 AFFiNE은 [워크스페이스마다 10명](https://docs.affine.pro/self-host-affine/features/basic-user-quota)까지이고, Docmost의 무료 Starter 라이선스는 2명까지입니다.

'확인 못 함'은 공식 글에서 있다는 말도 없다는 말도 찾지 못했다는 뜻입니다. 없다는 뜻은 아닙니다.

같은 검색에 **옵시디언과 Anytype**도 자주 나오지만, 팀이 로그인해서 쓰는 서버는 아닙니다. 옵시디언은 [내 컴퓨터 폴더에 Markdown 파일로](https://obsidian.md/help/data-storage) 저장합니다. Anytype은 내 컴퓨터에 까는 앱이고, 기기 사이를 맞추는 서버를 [직접 띄울 수 있습니다](https://github.com/anyproto/any-sync-dockercompose). [MCP 서버](https://github.com/anyproto/anytype-mcp)는 그 앱에 말을 거는 별도 프로그램입니다.

<a id="what-inkling-does-not-have"></a>
## Inkling에 없는 것

- 데스크톱 앱과 폰 앱이 없습니다. PostgreSQL도 꼭 필요합니다. salt.md는 프로그램 하나와 파일 하나면 됩니다. 이런 점은 [Inkling이 부족한 점](COMPARISON.ko.md#where-inkling-is-weaker)에 더 있습니다.
- 서버 프로세스를 하나만 띄울 수 있습니다. Outline은 [여러 개로 늘리는 방법](https://docs.getoutline.com/s/hosting/doc/horizontal-scaling-hkfU5Stao7)을 설명서에 적어 두었습니다.
- OpenID Connect 로그인은 되지만 SAML, LDAP, SCIM은 안 됩니다. Docmost는 [유료판에 셋 다](https://github.com/docmost/docmost#paid-editions) 있습니다.
- 자체 AI가 없습니다. 글을 쓰고 요약하는 일은 연결한 AI가 합니다.
- 뒤에 회사가 없고 유료 지원도 없습니다. 새 프로젝트이고 쓰는 사람이 적습니다.

Inkling은 여러 사람의 AI가 같은 노트에 함께 쓰는 경우를 생각하고 만들었습니다. AI는 [자기가 읽은 버전을 기준으로](MCP.ko.md#에이전트를-위한-안내) 섹션 하나만 고치고, 고친 것을 [제안으로 남겨](GUIDE.ko.md#에이전트-제안-검토하기) 사람이 고르게 할 수 있고, 할 일을 [보드 하나에서 나눠](SHARED-BOARD.ko.md) 맡습니다. 내 노트에 다른 사람의 AI가 쓸 일이 없다면 이런 기능은 덜 중요하고, 다른 것이 더 맞을 수 있습니다.

<a id="which-one-for-what"></a>
## 이런 경우라면

- **혼자, 컴퓨터 한 대:** 파일로 저장하는 앱이 간단합니다. [로컬 노트에 Claude 연결하기](NOTES-MCP.ko.md)를 보세요.
- **관리할 것이 적었으면 하는 작은 팀:** salt.md
- **여러 부서가 보는 회사 위키:** Outline, 또는 Docmost. 세 명부터는 Docmost에 AI를 붙이려면 라이선스를 사야 합니다.
- **화이트보드와 문서를 한곳에서:** AFFiNE
- **Git 저장소에서 문서를 뽑아 쓰기:** tela의 [Atlas](https://github.com/zcag/tela#why-tela)
- **여러 명이 각자 AI를 붙여 같은 페이지와 데이터베이스에서 일하기:** Inkling, Qotion, salt.md. 같은 일을 셋에 시켜 보고 고르세요.

<a id="before-you-decide"></a>
## 정하기 전에 해 볼 것

표만 보고는 알 수 없는 네 가지입니다. 시험 삼아 설치하면 하나에 몇 분이면 됩니다.

1. AI를 연결하고 도구 목록을 보여 달라고 해서, 정말 쓸 수 있는지 봅니다.
2. 두 번째 계정으로 들어가, 그 사람의 AI에게 내 개인 페이지가 보이지 않는지 확인합니다.
3. AI 둘에게 같은 문단을 동시에 고치게 하고 무엇이 남는지 읽어 봅니다.
4. 백업을 만들어 다른 곳에 복원해 봅니다.

틀렸거나 낡은 내용이 있으면 근거 링크와 함께 [이슈로 알려 주세요](https://github.com/PROVE1352/inkling/issues). 고치겠습니다.
