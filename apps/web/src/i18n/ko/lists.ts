// 목록 화면, 사이드바의 창, 캘린더를 components/ui로 바꾸면서 새로 쓴 문구 (0.30).
import type en from '../en/lists'

export default {
  'lists.loadFailed': '목록을 불러오지 못했습니다.',

  'later.empty': '저장한 항목이 없습니다',
  'later.emptyHint': '페이지, 댓글 스레드, 알림에서 "나중에\u00a0보기"를 누르면 여기에 쌓입니다.',
  'later.dueGroup': '리마인더 시각이 된 것',
  'later.savedGroup': '저장한 것',

  'threads.tabNew': '새 답글',
  'threads.tabAll': '모두',
  'threads.seeAll': '모든 스레드 보기',
  'threads.emptyAllHint': '댓글을 새로 달거나 답글을 달면 그 스레드를 따라가게 됩니다.',

  'shared.intro':
    '링크를 가진 사람은 누구나 로그인 없이 읽을 수 있습니다. 폴더를 공개하면 개인 페이지를 뺀 하위 페이지 전체가 함께 공개됩니다.',
  'shared.empty': '웹에 공개한 페이지가 없습니다',
  'shared.emptyHint': '페이지 위쪽의 지구본 단추나 페이지 메뉴의 "웹에 공유"로 공개할 수 있습니다.',
  'shared.noEndGroup': '기한 없이 공개 중',
  'shared.setEnd': '기한 정하기',
  'shared.changeEnd': '기한 바꾸기',
  'shared.openGroup': '기한을 두고 공개 중',
  'shared.closedGroup': '지금은 열리지 않는 링크',
  'shared.noEnd': '기한 없음',
  'shared.withPassword': '비밀번호 있음',
  'shared.noPassword': '비밀번호 없음',
  'shared.copyLink': '링크 복사',
  'shared.more': '{title} 더보기',
  'shared.openLink': '공개된 페이지 열기',
  'shared.openPage': 'Inkling에서 열기',
  'shared.stopConfirm': '\'{title}\' 공유를 중지할까요? 링크가 바로 열리지 않게 됩니다.',

  'tags.empty': '아직 태그가 없습니다',
  'tags.emptyHint': '페이지 본문에 #태그를 적으면 여기에 모입니다.',
  'tags.allTags': '모든 태그',
  'tags.others': '다른 태그',
  'tags.find': '태그 찾기',

  'calendar.filtersOff_other': '표시할 항목, {count}개 숨김',
  'calendar.itemCount_other': '항목 {count}개',

  'folder.inside_other': '페이지 {count}개',
} satisfies Partial<Record<keyof typeof en, string>>
