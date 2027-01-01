# 셀프호스팅 노션 대안 비교: AI(MCP) 연결까지

English: [ALTERNATIVES.md](ALTERNATIVES.md).

노션처럼 쓰되 데이터는 로컬이나 팀 서버에 직접 두고, Claude Code·Codex·Cursor 같은 AI 에이전트도 연결하고 싶은 분을 위한 비교 글입니다. 직접 호스팅할 수 있는 여덟 가지 도구를 정리했습니다. 2026년 12월 31일에 각 프로젝트의 공식 문서, 저장소, 가격 페이지를 확인했고 칸마다 근거 링크를 달았습니다. 앱, 오프라인 지원, 가져오기, 페이지별 권한, 다이어그램까지 보려면 이 가운데 다섯 가지를 더 자세히 비교한 [COMPARISON.ko.md](COMPARISON.ko.md)를 참고하세요.

먼저 두 가지를 밝힙니다. 이 글은 여덟 가지 중 하나인 Inkling의 개발자가 작성했습니다. 또한 직접 실행해 본 것은 Inkling뿐이고 나머지는 설치하지 않고 공식 문서로만 확인했습니다. 따라서 체감 속도나 사용 편의성 같은 주관적 평가는 적지 않았습니다.

여기에 소개하는 도구는 모두 서버를 띄우고 브라우저나 전용 앱으로 접속해 씁니다. 노트는 설치한 컴퓨터나 서버에 저장되지만, AI를 연결하면 AI가 읽은 내용은 해당 AI 제공사 서버로 전송됩니다.

<a id="short-answer"></a>
## 먼저 결론

- **무료로 설치해도 AI가 MCP로 읽고 쓸 수 있는 도구:** Inkling, Outline, Qotion, salt.md, tela
- **읽기만 가능한 도구:** AFFiNE. AI 기능을 켜야 하며, 쓰기 도구는 개발 버전에만 있습니다.
- **MCP 사용에 라이선스가 필요한 도구:** Docmost, AppFlowy. Docmost는 12월 31일부터 [멤버 2명까지 무료 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0)를 제공합니다.
- **노션 스타일 데이터베이스를 무료로 제공하고 AI가 다룰 수 있는 도구:** Inkling, Qotion, salt.md
- **설치 구성이 가장 단순한 도구:** salt.md. 실행 파일 하나와 SQLite 파일이 전부입니다.
- **역사가 길고 사용자가 훨씬 많은 도구:** AFFiNE, AppFlowy, Outline, Docmost. 이날 기준 GitHub 스타가 각각 8만 3천, 8만 1천, 4만 1천, 2만 2천 개였습니다. Qotion, salt.md, tela, Inkling은 규모가 작은 신생 프로젝트입니다.

혼자 컴퓨터 한 대에서 쓴다면 이 가운데 어느 것도 필요 없을 수 있습니다. 옵시디언처럼 로컬 파일로 저장하는 앱이 훨씬 간단합니다. 자세한 방법은 [로컬 노트에 AI 연결하기](NOTES-MCP.ko.md)에 정리해 두었습니다.

<a id="mcp-license-and-what-you-have-to-run"></a>
## MCP, 라이선스, 설치에 필요한 구성

| 이름 | 서버 라이선스 | 무료 설치 시 MCP 지원 | AI 인증 방식 | 무료 버전의 데이터베이스 | 필요한 구성 |
|---|---|---|---|---|---|
| **AFFiNE** [0.27.5, 12월 26일](https://github.com/toeverything/AFFiNE/releases/tag/v0.27.5) | [대부분 MIT, 서버는 별도 라이선스](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE). [무료 Community Edition은 예외](https://github.com/toeverything/AFFiNE/blob/canary/packages/backend/server/LICENSE) | [AI 기능을 켜면 사용 가능. 검색과 읽기만 지원, 쓰기는 개발 버전만](https://affine.pro/mcp) | [앱별 연결 키. OAuth 로그인 없음](https://affine.pro/mcp) | [표, 칸반, 캘린더](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts). [AI 편집 불가](https://affine.pro/mcp) | [서버, PostgreSQL, Redis](https://docs.affine.pro/self-host-affine/) |
| **AppFlowy** [서버 0.24.0, 12월 30일](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#release-notes) | [상용, 소스 비공개. 오픈소스 서버는 아카이브됨](https://github.com/AppFlowy-IO/AppFlowy-Cloud#readme) | [미지원. One, Team, Enterprise 라이선스 필요](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docs/docker-compose.md#ai-apps-mcp) ([One은 월 6달러](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing)) | [OAuth](https://github.com/AppFlowy-IO/AppFlowy-Web/blob/main/doc/MCP.md) | [지원. 칸반 보드 포함](https://github.com/AppFlowy-IO/AppFlowy#readme) | [컨테이너 약 12개. PostgreSQL, Redis, MinIO 포함](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docker-compose.yml) |
| **Docmost** [0.99.0, 12월 31일](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [AGPL-3.0, 유료 버전 별도](https://docmost.com/docs/editions) | [라이선스 없이 불가. Business·Enterprise](https://docmost.com/docs/user-guide/mcp) 또는 [2명까지 무료인 Starter 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [OAuth 또는 API 키](https://docmost.com/docs/user-guide/mcp) | [Bases는 유료](https://github.com/docmost/docmost#paid-editions). [Starter 라이선스](https://github.com/docmost/docmost/releases/tag/v0.99.0)에 포함 | [앱, PostgreSQL, Redis](https://docmost.com/docs/installation) |
| **Inkling** [0.47.1, 12월 31일](https://github.com/PROVE1352/inkling/blob/main/CHANGELOG.md) | [MIT, 유료 버전 없음](https://github.com/PROVE1352/inkling/blob/main/LICENSE) | [지원. 도구 50개, 읽기와 쓰기](MCP.ko.md#할-수-있는-일-도구) | [OAuth](MCP.ko.md#claude-code) 또는 [토큰](MCP.ko.md#로그인을-못-하는-앱-에이전트-연결-토큰) | [표, 보드, 흐름, 캘린더, 갤러리, 타임라인, 차트, 폼, 리스트](GUIDE.ko.md#데이터베이스) | [앱, PostgreSQL](../deploy/DEPLOY.ko.md) |
| **Outline** [1.14.1, 12월 22일](https://github.com/outline/outline/releases/tag/v1.14.1) | [BSL 1.1. 경쟁 서비스 판매 금지, 2030-12-22에 Apache 2.0으로 전환](https://github.com/outline/outline/blob/main/LICENSE) | [지원. 문서에 서버 주소 뒤 `/mcp`를 붙이라고 안내](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL). [읽기와 쓰기](https://github.com/outline/outline/tree/main/server/mcp/tools). 단, [가격 페이지](https://www.getoutline.com/pricing)에는 클라우드 요금제에만 MCP가 표기됨 | [OAuth 또는 API 키](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) | [문서에서 찾지 못함. 문서 속성은 유료](https://docs.getoutline.com/s/guide/doc/data-attributes-8nPrT7b6Qa) | [앱, PostgreSQL, Redis](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG), [외부 인증 제공자 또는 메일 서버. 비밀번호 로그인 없음](https://docs.getoutline.com/s/hosting/doc/authentication-7ViKRmRY5o) |
| **Qotion** [0.0.2, 12월 29일](https://github.com/fastestdevalive/qotion/releases/tag/v0.0.2) | [MIT](https://github.com/fastestdevalive/qotion/blob/main/LICENSE) | [지원. 읽기와 쓰기](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [OAuth 또는 API 토큰](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [표, 보드, 캘린더, 리스트](https://github.com/fastestdevalive/qotion#features) | [앱, PostgreSQL](https://github.com/fastestdevalive/qotion#architecture) |
| **salt.md** [1.1.11, 12월 12일](https://github.com/saltmd/salt.md/releases/tag/v1.1.11) | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/main/LICENSE) | [지원. 도구 33개, 읽기와 쓰기](https://salt.md/wiki/mcp-tools/) | [OAuth 또는 토큰](https://salt.md/wiki/agent-access/) | [표, 보드, 리스트, 갤러리, 캘린더, 타임라인, 폼](https://salt.md/wiki/views/) | [실행 파일 하나와 SQLite 파일](https://salt.md/wiki/self-hosting/) |
| **tela** [0.12.6, 12월 21일](https://github.com/zcag/tela/releases/tag/v0.12.6) | [AGPL-3.0. SSO, 감사 기록, SCIM은 유료 버전](https://github.com/zcag/tela/blob/main/docs/licensing.md) | [지원. 읽기와 쓰기](https://github.com/zcag/tela#connect-your-agents-mcp) | [토큰. OAuth는 WorkOS 설정 시 지원](https://github.com/zcag/tela#auth-mcp-oauth--federated-sign-in-optional) | [스프레드시트 페이지는 있으나 데이터베이스 없음. 해당 용도는 노션 권장](https://telawiki.com/compare/notion/) | [컨테이너 여러 개. PostgreSQL과 pgvector 포함](https://github.com/zcag/tela/blob/main/deploy/docker-compose.yml) |

<a id="appflowy-qotion-and-tela-moving-in-apps-limits"></a>
## AppFlowy, Qotion, tela: 가져오기, 앱, 제한

이 세 도구는 [COMPARISON.ko.md](COMPARISON.ko.md)에 빠져 있어 나머지 항목을 여기에 정리합니다.

| 이름 | 동시 편집 | 노션 가져오기 | 전용 앱 | 무료 버전 제한 |
|---|---|---|---|---|
| **AppFlowy** | [지원](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) | 확인 못 함 | [데스크톱, Android, iOS](https://github.com/AppFlowy-IO/AppFlowy#user-installation). [자체 서버 연결은 유료](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing) | [사용자 1명, 게스트 3명](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) |
| **Qotion** | [지원](https://github.com/fastestdevalive/qotion#features) | [지원. 페이지는 AI 앱으로](https://github.com/fastestdevalive/qotion#quick-start), [데이터베이스는 CLI로](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/import.md) | 확인 못 함. [모바일 웹 지원](https://github.com/fastestdevalive/qotion#screenshots) | [두 번째 릴리스. 개발자도 아직 거친 부분이 있다고 명시](https://github.com/fastestdevalive/qotion/blob/main/CHANGELOG.md) |
| **tela** | [지원](https://github.com/zcag/tela#why-tela) | [Markdown 폴더. 안내서에 노션 언급 없음](https://github.com/zcag/tela/blob/main/backend/internal/api/import_guide.md) | 확인 못 함 | [SSO, 감사 기록, SCIM은 라이선스 키 구매 필요](https://github.com/zcag/tela/blob/main/docs/licensing.md) |

인원 제한이 있는 도구가 둘 더 있습니다. 무료 셀프호스팅 AFFiNE은 [워크스페이스당 10명](https://docs.affine.pro/self-host-affine/features/basic-user-quota)까지, Docmost의 무료 Starter 라이선스는 2명까지입니다.

'확인 못 함'은 공식 문서에서 지원 여부 자체를 찾지 못했다는 뜻이며, 해당 기능이 없다는 의미는 아닙니다.

같은 검색에서 자주 언급되는 **옵시디언과 Anytype**은 팀이 로그인해 쓰는 중앙 서버 방식이 아닙니다. 옵시디언은 [내 컴퓨터 폴더에 Markdown 파일로](https://obsidian.md/help/data-storage) 저장합니다. Anytype은 로컬에 설치하는 앱이며 기기 간 동기화 서버를 [직접 띄울 수 있습니다](https://github.com/anyproto/any-sync-dockercompose). [MCP 서버](https://github.com/anyproto/anytype-mcp)는 그 앱과 통신하는 별도 프로그램입니다.

<a id="what-inkling-does-not-have"></a>
## Inkling에 없는 것

- 데스크톱 앱과 모바일 앱이 없습니다. PostgreSQL도 필수입니다. 반면 salt.md는 실행 파일 하나와 파일 하나면 됩니다. 자세한 내용은 [Inkling이 부족한 점](COMPARISON.ko.md#where-inkling-is-weaker)을 참고하세요.
- 서버 프로세스를 하나만 띄울 수 있습니다. Outline은 [수평 확장 방법](https://docs.getoutline.com/s/hosting/doc/horizontal-scaling-hkfU5Stao7)을 공식 문서로 안내합니다.
- OpenID Connect 로그인은 지원하지만 SAML, LDAP, SCIM은 지원하지 않습니다. Docmost는 [유료 버전에서 셋 다](https://github.com/docmost/docmost#paid-editions) 지원합니다.
- 내장 AI 모델이 없습니다. 글 작성과 요약은 연결한 AI 에이전트가 담당합니다.
- 배후 기업이나 유료 지원이 없습니다. 신생 프로젝트이며 사용자 수도 적습니다.

Inkling은 여러 사람의 AI가 같은 노트에 함께 쓰는 상황을 염두에 두고 만들었습니다. AI는 [자신이 읽은 버전을 기준으로](MCP.ko.md#에이전트를-위한-안내) 섹션 하나만 수정하고, 변경 내용을 [제안으로 남겨](GUIDE.ko.md#에이전트-제안-검토하기) 사람이 선별 적용할 수 있으며, 할 일을 [보드 하나에서 나눠](SHARED-BOARD.ko.md) 맡습니다. 내 노트에 다른 사람의 AI가 함께 쓸 일이 없다면 이런 기능은 덜 중요하고 다른 도구가 더 잘 맞을 수 있습니다.

<a id="which-one-for-what"></a>
## 상황별 추천

- **혼자 컴퓨터 한 대에서 사용:** 로컬 파일 기반 앱이 간단합니다. [로컬 노트에 AI 연결하기](NOTES-MCP.ko.md)를 참고하세요.
- **관리 부담을 최소화하고 싶은 소규모 팀:** salt.md
- **여러 부서가 함께 쓰는 사내 위키:** Outline 또는 Docmost. 단, 3명 이상이 Docmost에 AI를 연결하려면 라이선스를 구매해야 합니다.
- **화이트보드와 문서를 한곳에서:** AFFiNE
- **Git 저장소에서 문서를 불러와 쓰기:** tela의 [Atlas](https://github.com/zcag/tela#why-tela)
- **여러 명이 각자 AI를 붙여 같은 페이지와 데이터베이스에서 협업:** Inkling, Qotion, salt.md. 같은 작업을 셋 다 시켜 보고 고르는 편이 확실합니다.

<a id="before-you-decide"></a>
## 선택 전 확인해 볼 것

비교표만으로는 알기 어려운 네 가지입니다. 시험 설치는 도구당 몇 분이면 충분합니다.

1. AI를 연결하고 도구 목록을 조회해 실제로 호출 가능한지 확인합니다.
2. 두 번째 계정으로 로그인해 그 사람의 AI에게 내 개인 페이지가 보이지 않는지 확인합니다.
3. AI 둘에게 같은 문단을 동시에 수정하게 한 뒤 최종 결과를 확인합니다.
4. 백업을 만들고 다른 위치에 복원해 봅니다.

틀렸거나 오래된 내용이 있다면 근거 링크와 함께 [이슈로 알려 주세요](https://github.com/PROVE1352/inkling/issues). 바로 반영하겠습니다.
