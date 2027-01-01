# 로컬 노트에 AI 연결하기: 옵시디언, 노션, 내 서버

English: [NOTES-MCP.md](NOTES-MCP.md).

내 컴퓨터에 있는 노트를 Claude Code, Codex, Cursor 같은 AI 에이전트가 읽고 편집하게 하려면 보통 MCP를 씁니다. MCP는 AI 앱이 외부 도구와 데이터를 다룰 때 쓰는 표준 연결 방식입니다. 노트가 어디에 저장되어 있는지, 몇 명이 함께 쓰는지에 따라 크게 세 가지 방법으로 나뉩니다.

<a id="short-answer"></a>
## 먼저 결론

- **혼자 컴퓨터 한 대에서 쓴다면** 옵시디언처럼 노트를 로컬 파일로 두고 AI를 직접 연결하는 편이 낫습니다. 관리할 서버가 없고 인터넷이 끊겨도 노트를 쓸 수 있습니다. Inkling 같은 서버를 띄우면 오히려 번거롭습니다.
- **이미 노션을 쓰고 있다면** 노션 공식 MCP를 연결하면 됩니다. 따로 설치할 것이 없습니다.
- **여러 명이 각자 AI를 연결해 쓰고, 데이터는 로컬이나 팀 서버에 두고 싶다면** MCP 서버가 내장된 팀 노트를 직접 띄워 씁니다.

어느 방식을 택하든 AI가 읽은 내용은 해당 AI 제공사 서버로 전송됩니다. '로컬'은 노트가 저장된 위치를 뜻할 뿐, AI에 전달된 내용까지 내 컴퓨터 안에만 머문다는 의미는 아닙니다. 옵시디언도 [공식 커넥터 문서](https://obsidian.md/help/connectors)에서 같은 점을 안내합니다.

<a id="the-three-side-by-side"></a>
## 세 가지 비교

2026년 12월 31일에 확인했으며, 칸마다 근거 문서를 링크했습니다. 근거를 찾지 못한 항목은 '확인 못 함'으로 적었습니다.

| | 옵시디언 + 로컬 MCP | 노션 공식 MCP | 내 서버 (Inkling) |
|---|---|---|---|
| 노트 저장 위치 | [내 컴퓨터 폴더의 Markdown 파일](https://obsidian.md/help/data-storage) | [노션 워크스페이스](https://developers.notion.com/guides/mcp/overview) | [설치한 컴퓨터나 서버의 데이터베이스](../deploy/DEPLOY.ko.md) |
| 설치할 것 | [앱과 커뮤니티 플러그인](https://github.com/coddingtonbear/obsidian-local-rest-api#quick-start) | [없음](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Docker와 컨테이너 서버](https://github.com/PROVE1352/inkling/blob/main/README.ko.md#내-컴퓨터에서-써-보기) |
| AI 인증 방식 | [플러그인이 발급한 API 키](https://github.com/coddingtonbear/obsidian-local-rest-api#mcp-clients) | [브라우저 로그인(OAuth)](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [브라우저 로그인(OAuth)](MCP.ko.md#claude-code). `http://` 주소에서는 [토큰](MCP.ko.md#로그인을-못-하는-앱-에이전트-연결-토큰) |
| claude.ai나 모바일에서 사용 | [불가. Anthropic 서버에서 접속하므로 내 컴퓨터에 닿지 못함](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | [가능](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [서버가 HTTPS로 외부에 열려 있을 때만 가능](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| 여러 명이 함께 사용 | [Obsidian Sync로 볼트 공유. 최대 20명, 모두 동일 권한](https://obsidian.md/help/sync/collaborate) | [가능. 노션 권한을 그대로 따름](https://www.notion.com/help/notion-mcp) | [가능. 역할과 페이지별 권한 지원](GUIDE.ko.md#페이지별-권한과-게스트) |
| 동시 편집 | [실시간 아님. 동기화 시 병합](https://obsidian.md/help/sync/collaborate) | [실시간](https://www.notion.com/help/collaborate-within-a-workspace) | [실시간, 커서 표시](GUIDE.ko.md#동시-편집) |
| AI가 읽은 뒤 노트가 바뀌었을 때 | [읽은 버전을 함께 보낸 경우 쓰기 거절](https://github.com/coddingtonbear/obsidian-local-rest-api#conditional-writes) | 확인 못 함 | [쓰기 거절 후 최신 내용 반환](MCP.ko.md#에이전트를-위한-안내) |
| AI 수정 검토 후 반영 | 확인 못 함 | [수정 제안. Business·Enterprise 요금제](https://developers.notion.com/guides/mcp/tools-comments) | [수정 제안. 변경 단위별 선택 적용](GUIDE.ko.md#에이전트-제안-검토하기) |
| 오프라인 사용 | [가능. 노트가 로컬 파일](https://obsidian.md/help/data-storage) | [미리 지정한 페이지만](https://www.notion.com/help/guides/working-offline-in-notion-everything-you-need-to-know) | [오프라인 사본을 켠 기기에서 열어 본 페이지만](GUIDE.ko.md#오프라인에서-쓰기) |
| 비용 | [무료. Sync는 1인당 월 4달러부터](https://obsidian.md/pricing) | 확인 못 함. [노션 도움말](https://www.notion.com/help/notion-mcp) 참고 | [무료, MIT](https://github.com/PROVE1352/inkling/blob/main/LICENSE). 서버 호스팅 비용은 별도 |

<a id="a-an-obsidian-vault-on-your-computer"></a>
## 가. 내 컴퓨터의 옵시디언 볼트

방법은 두 가지이며, 상황에 따라 MCP가 아예 필요 없을 수도 있습니다.

**MCP 없이 연결.** 볼트는 Markdown 파일이 모여 있는 일반 폴더입니다. Claude Code나 Codex처럼 로컬에서 실행되는 AI 에이전트는 이 파일을 바로 읽고 수정할 수 있습니다. 볼트 폴더에서 실행하기만 하면 됩니다. 옵시디언의 링크, 속성, 캔버스 파일 작성법을 알려 주는 [공식 스킬](https://obsidian.md/help/connectors)도 제공됩니다.

```bash
claude plugin marketplace add obsidianmd/obsidian-skills
claude plugin install obsidian@obsidian-skills
```

**MCP로 연결.** 로컬 파일에 직접 접근하지 못하는 앱을 쓰거나, 옵시디언의 검색 기능을 활용하고 싶을 때 선택합니다. 커뮤니티 플러그인 [Local REST API with MCP](https://github.com/coddingtonbear/obsidian-local-rest-api)에 MCP 서버가 들어 있습니다.

1. 옵시디언에서 플러그인을 설치하고 활성화합니다. **설정 → Local REST API**에서 API 키를 복사합니다.
2. Claude Code에 추가합니다.

   ```bash
   claude mcp add --transport http obsidian https://127.0.0.1:27124/mcp/ --header "Authorization: Bearer <API 키>"
   ```

3. 플러그인은 자체 서명 인증서를 사용합니다. 앱이 인증서 오류로 접속하지 못하면 [플러그인 설명](https://github.com/coddingtonbear/obsidian-local-rest-api#rest-api)대로 해당 인증서를 신뢰하도록 등록합니다.

서버가 플러그인 안에서 동작하므로 옵시디언을 켜 두어야 합니다. AI에게 쓰기 권한을 맡기기 전에 Git이나 별도 백업으로 볼트 사본을 만들어 두세요.

**이 방식이 부족할 때:** 다른 사람과 같은 노트를 실시간으로 편집해야 할 때, 또는 모바일 claude.ai 등 원격 환경에서도 노트를 보고 싶을 때입니다.

<a id="b-notions-own-mcp-server"></a>
## 나. 노션 공식 MCP

```bash
claude mcp add --transport http notion https://mcp.notion.com/mcp
```

그다음 Claude Code에서 `/mcp`를 실행해 로그인합니다. 다른 AI 앱에서는 커넥터 목록에서 Notion을 찾으면 됩니다. AI는 내가 노션에서 볼 수 있는 범위까지만 접근합니다.

노션이 예전에 공개한 `notion-mcp-server`는 내 컴퓨터에서 실행되지만 노트 자체는 여전히 노션 서버에 있습니다. [README](https://github.com/makenotion/notion-mcp-server#readme)에도 더는 유지보수하지 않으니 위 주소를 쓰라고 안내되어 있습니다.

**이 방식이 부족할 때:** 노트를 외부 서버에 둘 수 없을 때입니다. 셀프호스팅 버전의 노션은 없으므로 다른 도구를 선택해야 합니다. 직접 설치해 쓰는 여덟 가지 대안은 [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md)에서 비교했습니다.

<a id="c-your-own-server"></a>
## 다. 로컬이나 팀 서버에 직접 띄우기

예시는 저희가 개발하는 Inkling입니다. 다른 도구도 [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md)에 정리되어 있으며 설치 흐름은 비슷합니다. Inkling은 Docker로 실행하는 웹 기반 서버입니다. 로컬 파일 기반 앱이 아니며, 완전한 오프라인 앱도 아닙니다.

1. 로컬에 설치합니다. [Docker](https://docs.docker.com/get-docker/)가 실행 중이어야 합니다. macOS와 Linux에서는 아래 한 줄을 실행합니다.

   ```bash
   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
   ```

   Windows에서는 PowerShell에 붙여 넣습니다.

   ```powershell
   irm https://prove1352.github.io/inkling/install.ps1 | iex
   ```

   질문이 나오면 그대로 Enter를 누릅니다. 이 컴퓨터에서만 사용한다는 뜻입니다. 스크립트를 먼저 확인하거나 Git으로 내려받는 방법은 [README](https://github.com/PROVE1352/inkling/blob/main/README.ko.md#내-컴퓨터에서-써-보기)에 있습니다.
2. 화면에 출력된 백업 암호를 적어 두고, 안내된 링크를 열어 계정을 만듭니다.
3. **설정 › 연결**에서 에이전트 연결 토큰을 발급합니다(읽기와 쓰기, 7일).
4. Claude Code에 추가합니다. 주소는 설치 완료 시 출력된 주소로 바꿉니다.

   ```bash
   claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <토큰>"
   ```

5. AI에게 페이지를 하나 만들어 보라고 요청합니다. 브라우저에 새 페이지가 생기고 내 이름 옆에 '(Claude Code 경유)'가 표시됩니다.

이렇게 설치하면 현재 컴퓨터에서만 접속할 수 있고, 백업은 매일 밤 같은 컴퓨터에 저장됩니다. 다른 사람과 함께 쓰려면 HTTPS 주소가 필요합니다. 도메인이 있는 서버에 설치하거나([배포 문서](../deploy/DEPLOY.ko.md)), [내 컴퓨터를 터널로 여는 방법](OPERATIONS.ko.md#21-a-tunnel-from-your-own-computer-045)을 쓸 수 있습니다. 이때는 각자 본인 계정으로 로그인하면 되므로 별도 토큰이 필요 없습니다.

**이 방식이 과할 때:** 혼자 컴퓨터 한 대에서 쓸 때입니다. 폴더 하나면 충분한 일에 데이터베이스 서버까지 띄우게 됩니다.

<a id="what-was-tried-and-what-was-read"></a>
## 직접 확인한 것과 문서로 확인한 것

'다'의 명령은 Inkling 0.45 문서를 기준으로 확인했습니다. '가'와 '나'는 2026년 12월 31일에 위에 링크한 공식 문서를 읽고 정리했으며, 이 글을 쓰면서 직접 실행해 보지는 않았습니다.
