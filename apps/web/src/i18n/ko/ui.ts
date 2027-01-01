import type en from '../en/ui'

// Korean translations. Keys must exist in ../en/ui.ts; missing ones fall back to English.
export default {
  'ui.help': '{about} 설명',

  'home.search': '검색',

  'due.emptyHint': '위에 할 일을 추가하거나, 아무 페이지의 체크리스트에 날짜를 적으면 여기에 모입니다.',
  'due.showEarlier': '{count}개 더 보기',
  'due.helpTitle': '할 일이 모이는 곳',

  'activity.filters': '필터',
  'activity.filtersOn': '필터 {count}개 켜짐',
  'activity.reset': '필터 지우기',
  'activity.openPage': '페이지 열기',
  'activity.details': '{title}, {who}: {what}',
  'activity.none': '아직 변경이 없습니다',
  'activity.noneHint': '사람과 AI가 수정한 내용이 여기에 모입니다.',

  'settings.signIn': '로그인',
  'settings.change': '변경',
  'settings.passwordRow': '비밀번호',
  'settings.passwordRowHint': '바꾸면 이 기기를 뺀 다른 기기는 로그아웃됩니다.',
  'settings.passwordTemporary': '관리자가 발급한 임시 비밀번호입니다. 새 비밀번호로 바꿔 주세요.',
  'settings.passwordNoMail': '이 서버는 메일을 보내지 않아 비밀번호를 잊어도 재설정 메일을 받을 수 없습니다. 관리자에게 재설정을 부탁해 주세요.',
  'share.linkLabel': '공개 링크',
  'settings.aiApps': 'AI 앱',
  'settings.aiAppsDesc': 'Claude 같은 앱이 이 노트를 읽고 쓰는 범위를 정합니다.',
  'settings.manage': '관리',
  'ical.shortDesc': '링크를 가진 사람은 누구나 내 날짜와 할 일을 읽을 수 있습니다.',
} satisfies Partial<Record<keyof typeof en, string>>
