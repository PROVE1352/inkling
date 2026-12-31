# 로컬 노트에 Claude 연결하기(MCP): 옵시디언, 노션, 내 서버

English: [NOTES-MCP.md](NOTES-MCP.md).

내 컴퓨터에 있는 노트를 Claude 같은 AI가 읽고 고치게 하려면 보통 MCP를 씁니다. MCP는 AI 앱이 다른 프로그램을 쓸 때 거치는 공통 연결 방식입니다. 방법은 크게 세 가지이고, 노트가 어디에 있는지와 몇 명이 쓰는지에 따라 맞는 것이 다릅니다.

<a id="short-answer"></a>
## 먼저 결론

- **혼자, 컴퓨터 한 대에서 쓴다면** 옵시디언처럼 노트를 내 컴퓨터에 파일로 두고 AI를 로컬로 연결하는 편이 낫습니다. 관리할 서버가 없고 인터넷이 끊겨도 노트를 쓸 수 있습니다. Inkling 같은 서버를 띄우면 일만 늘어납니다.
- **이미 노션을 쓰고 있다면** 노션이 직접 운영하는 MCP를 연결하면 됩니다. 설치할 것이 없습니다.
- **여러 명이 각자 AI를 붙여 쓰고, 노트는 우리 컴퓨터나 서버에 두고 싶다면** MCP가 들어 있는 노트 서버를 설치합니다.

어느 쪽이든 AI가 읽은 부분은 그 AI를 만든 회사로 갑니다. '로컬'은 노트가 저장된 곳을 말할 뿐, AI에게 보낸 내용까지 내 컴퓨터에 머문다는 뜻은 아닙니다. 옵시디언도 [자기 연결 기능을 설명하면서](https://obsidian.md/help/connectors) 같은 말을 합니다.

<a id="the-three-side-by-side"></a>
## 세 가지 비교

2026년 12월 31일에 확인했고, 칸마다 근거로 본 글을 링크했습니다. 근거를 찾지 못한 칸에는 '확인 못 함'이라고 적었습니다.

| | 옵시디언 + 로컬 MCP | 노션 공식 MCP | 내 서버(Inkling) |
|---|---|---|---|
| 노트가 저장되는 곳 | [내 컴퓨터 폴더 안의 Markdown 파일](https://obsidian.md/help/data-storage) | [노션의 내 워크스페이스](https://developers.notion.com/guides/mcp/overview) | [설치한 컴퓨터나 서버의 데이터베이스](../deploy/DEPLOY.ko.md) |
| 설치할 것 | [앱과 커뮤니티 플러그인](https://github.com/coddingtonbear/obsidian-local-rest-api#quick-start) | [없음](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Docker와 그 안에서 도는 서버](https://github.com/PROVE1352/inkling/blob/main/README.ko.md#내-컴퓨터에서-써-보기) |
| AI가 접속하는 방법 | [플러그인이 만든 API 키](https://github.com/coddingtonbear/obsidian-local-rest-api#mcp-clients) | [브라우저 로그인(OAuth)](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [브라우저 로그인(OAuth)](MCP.ko.md#claude-code). `http://` 주소에서는 [토큰](MCP.ko.md#로그인을-못-하는-앱-에이전트-연결-토큰) |
| claude.ai나 폰에서 쓰기 | [안 됨. Anthropic 서버에서 접속하므로 내 컴퓨터에 닿지 못함](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | [됨](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [서버가 HTTPS로 인터넷에 열려 있을 때만](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| 여러 명이 쓰기 | [Obsidian Sync로 볼트 공유. 20명까지, 모두 같은 권한](https://obsidian.md/help/sync/collaborate) | [됨. 노션 권한을 그대로 따름](https://www.notion.com/help/notion-mcp) | [됨. 역할과 페이지별 권한](GUIDE.ko.md#페이지별-권한과-게스트) |
| 한 노트를 둘이 동시에 고치기 | [실시간은 아님. 동기화할 때 합쳐짐](https://obsidian.md/help/sync/collaborate) | [실시간](https://www.notion.com/help/collaborate-within-a-workspace) | [실시간, 커서도 보임](GUIDE.ko.md#동시-편집) |
| AI가 읽은 뒤에 노트가 바뀌었다면 | [읽은 버전을 함께 보낸 경우 쓰기를 거절](https://github.com/coddingtonbear/obsidian-local-rest-api#conditional-writes) | 확인 못 함 | [쓰기를 거절하고 지금 내용을 돌려줌](MCP.ko.md#에이전트를-위한-안내) |
| AI가 고친 것을 사람이 보고 받아들이기 | 확인 못 함 | [수정 제안. Business와 Enterprise 요금제](https://developers.notion.com/guides/mcp/tools-comments) | [수정 제안. 바뀐 곳마다 고를 수 있음](GUIDE.ko.md#에이전트-제안-검토하기) |
| 인터넷 없이 쓰기 | [됨. 노트가 파일임](https://obsidian.md/help/data-storage) | [미리 표시해 둔 페이지만](https://www.notion.com/help/guides/working-offline-in-notion-everything-you-need-to-know) | [오프라인 사본을 켠 기기에서 한 번 열어 본 페이지만](GUIDE.ko.md#오프라인에서-쓰기) |
| 값 | [무료. Sync는 한 사람에 월 4달러부터](https://obsidian.md/pricing) | 확인 못 함. [노션 도움말](https://www.notion.com/help/notion-mcp) 참고 | [무료, MIT](https://github.com/PROVE1352/inkling/blob/main/LICENSE). 서버를 빌리면 그 값은 따로 |

<a id="a-an-obsidian-vault-on-your-computer"></a>
## 가. 내 컴퓨터의 옵시디언 볼트

방법이 둘이고, MCP가 아예 필요 없을 수도 있습니다.

**MCP 없이.** 볼트는 Markdown 파일이 든 폴더입니다. Claude Code처럼 내 컴퓨터에서 도는 AI는 이 파일을 바로 읽고 고칩니다. 볼트 폴더에서 실행하기만 하면 됩니다. 옵시디언의 링크, 속성, 캔버스 파일 쓰는 법을 가르치는 [스킬](https://obsidian.md/help/connectors)도 옵시디언이 직접 내놓았습니다.

```bash
claude plugin marketplace add obsidianmd/obsidian-skills
claude plugin install obsidian@obsidian-skills
```

**MCP로.** 파일을 직접 열지 못하는 앱을 쓰거나, 옵시디언의 검색을 쓰게 하고 싶을 때 고릅니다. 커뮤니티 플러그인 [Local REST API with MCP](https://github.com/coddingtonbear/obsidian-local-rest-api)에 MCP 서버가 들어 있습니다.

1. 옵시디언에서 플러그인을 설치하고 켭니다. **설정 → Local REST API**에서 API 키를 복사합니다.
2. Claude Code에 추가합니다.

   ```bash
   claude mcp add --transport http obsidian https://127.0.0.1:27124/mcp/ --header "Authorization: Bearer <API 키>"
   ```

3. 플러그인은 인증서를 스스로 만들어 씁니다. 앱이 인증서 때문에 접속하지 못하면 [플러그인 설명](https://github.com/coddingtonbear/obsidian-local-rest-api#rest-api)대로 그 인증서를 믿도록 등록합니다.

서버가 플러그인 안에 있어서 옵시디언을 켜 두어야 합니다. AI에게 쓰기를 맡기기 전에 Git이든 다른 백업이든 볼트 사본을 하나 만들어 두세요.

**이걸로 모자라는 때:** 다른 사람과 같은 노트를 동시에 써야 할 때, 폰의 claude.ai에서도 노트를 보고 싶을 때입니다.

<a id="b-notions-own-mcp-server"></a>
## 나. 노션 공식 MCP

```bash
claude mcp add --transport http notion https://mcp.notion.com/mcp
```

그다음 Claude Code에서 `/mcp`를 실행해 로그인합니다. 다른 앱에서는 커넥터 목록에서 Notion을 찾으면 됩니다. AI는 내가 노션에서 볼 수 있는 것만 봅니다.

노션이 예전에 공개한 `notion-mcp-server`는 내 컴퓨터에서 돌지만, 노트는 그대로 노션에 있습니다. [README](https://github.com/makenotion/notion-mcp-server#readme)에도 더는 관리하지 않으니 위의 주소를 쓰라고 적혀 있습니다.

**이걸로 모자라는 때:** 노트를 남의 서버에 두면 안 될 때입니다. 직접 설치하는 노션은 찾지 못했으니 앱을 바꿔야 합니다. 설치해서 쓰는 여덟 가지를 [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md)에서 비교했습니다.

<a id="c-your-own-server"></a>
## 다. 내 컴퓨터나 내 서버에 노트 서버 설치하기

예시는 저희가 만드는 Inkling입니다. 다른 것은 [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md)에 있고 순서는 비슷합니다. Inkling은 Docker로 띄우는 서버이고 브라우저로 씁니다. 노트를 파일로 저장하는 앱이 아니고, 인터넷 없이 완전히 도는 앱도 아닙니다.

1. 내 컴퓨터에 설치합니다. [Docker](https://docs.docker.com/get-docker/)가 켜져 있어야 합니다. macOS와 리눅스에서는 이 한 줄입니다.

   ```bash
   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
   ```

   윈도우에서는 PowerShell에 붙여 넣습니다.

   ```powershell
   irm https://prove1352.github.io/inkling/install.ps1 | iex
   ```

   질문이 나오면 그냥 Enter를 누릅니다. 이 컴퓨터에서 나만 쓴다는 뜻입니다. 스크립트를 먼저 읽어 보거나 Git으로 받는 방법은 [README](https://github.com/PROVE1352/inkling/blob/main/README.ko.md#내-컴퓨터에서-써-보기)에 있습니다.
2. 화면에 나온 백업 암호를 적어 두고, 링크를 열어 계정을 만듭니다.
3. **설정 › 연결**에서 에이전트 연결 토큰을 만듭니다(읽기와 쓰기, 7일).
4. Claude Code에 추가합니다. 주소는 설치가 끝날 때 나온 것으로 바꿉니다.

   ```bash
   claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <토큰>"
   ```

5. AI에게 페이지를 하나 만들어 보라고 합니다. 브라우저에 그 페이지가 생기고 내 이름 옆에 '(Claude Code 경유)'가 붙습니다.

이렇게 설치하면 내 컴퓨터에서만 열립니다. 백업은 밤마다 같은 컴퓨터에 만듭니다. 다른 사람과 같이 쓰려면 https 주소가 필요합니다. 도메인이 있는 서버에 설치하거나([배포 문서](../deploy/DEPLOY.ko.md)), [내 컴퓨터를 터널로 여는 방법](OPERATIONS.ko.md#21-a-tunnel-from-your-own-computer-045)이 있습니다. 그때는 사람마다 자기 계정으로 로그인하면 되고 토큰은 필요 없습니다.

**이게 지나친 때:** 혼자 컴퓨터 한 대에서 쓸 때입니다. 폴더 하나면 될 일에 데이터베이스를 돌리게 됩니다.

<a id="what-was-tried-and-what-was-read"></a>
## 해 본 것과 읽기만 한 것

'다'의 명령은 Inkling 0.45 설명서에 있는 그대로입니다. '가'와 '나'는 2026년 12월 31일에 위에 링크한 공식 문서를 읽고 정리한 것이고, 이 글을 쓰면서 직접 돌려 보지는 않았습니다.
