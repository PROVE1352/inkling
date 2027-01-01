import type en from '../en/sidebar-order'

// 사이드바 순서(docs/adr/2590-*, 2591-*, 2592-*), 접히는 계정 칸, 에이전트가 만든 워크스페이스 알림(docs/adr/2596-*).
export default {
  'rowMenu.pin': '맨 위에 고정',
  'rowMenu.unpin': '고정 해제',
  'rowMenu.sortByTitle': '하위 페이지 제목순 정렬',
  'rowMenu.agentDefaultOn': '에이전트가 만드는 새 페이지는 이제 "{title}" 아래로 들어갑니다.',
  'rowMenu.agentDefaultOff': '에이전트가 만드는 새 페이지는 이제 맨 위에 놓입니다.',
  'rowMenu.agentDefault': '에이전트 새 페이지를 여기에',
  'tree.pinned': '고정됨',
  'tree.orderFailed': '순서를 바꾸지 못했습니다',

  // 페이지 줄 위의 구분선(docs/adr/2598-*)
  'rowMenu.dividerAdd': '위에 구분선 추가',
  'rowMenu.dividerRename': '구분선 이름 바꾸기',
  'rowMenu.dividerRemove': '구분선 지우기',
  'tree.dividerPlaceholder': '이름 (비워도 됨)',
  'tree.divider': '구분선',

  'sidebarOrder.group': '사이드바 순서',
  'sidebarOrder.sharedTitle': '공유 섹션을 제목순으로',
  'sidebarOrder.sharedDesc': '모두에게 적용됩니다. 고정한 페이지는 맨 위에 남습니다.',
  'sidebarOrder.privateTitle': '내 개인 섹션을 제목순으로',
  'sidebarOrder.privateDesc': '나에게만 적용됩니다. 고정한 페이지는 맨 위에 남습니다.',

  'agentDefault.title': '에이전트 새 페이지 위치',
  'agentDefault.desc': 'AI나 API 토큰이 위치를 정하지 않고 만든 공유 페이지가 이 페이지 아래로 갑니다. 사이드바 메뉴의 "에이전트 새 페이지를 여기에"로 고릅니다.',
  'agentDefault.none': '맨 위 단계(지정 안 함)',
  'agentDefault.clear': '해제',


  'notifications.agentWorkspace': '에이전트가 만든 워크스페이스입니다',
} satisfies Record<keyof typeof en, string>
