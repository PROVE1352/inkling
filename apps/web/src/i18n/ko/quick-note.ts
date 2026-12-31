import type en from '../en/quick-note'

// 빠른 메모 (components/quickNote, docs/adr/3043-*).
export default {
  'quick.title': '빠른 메모',
  'quick.folder': '빠른 메모',
  'quick.placeholder': '떠오른 것을 적으세요',
  'quick.where': '{workspace} 개인 영역',
  'quick.whereHere': '오프라인 · 이 기기에 저장했다가 올립니다',
  'quick.showAll': '빠른 메모 모두 보기',
  'quick.drop': '버리기',
  'quick.dropped': '메모를 버렸습니다',
  'quick.saving': '저장하는 중…',
  'quick.saved': '빠른 메모에 저장했습니다',
  'quick.savedHere': '이 기기에 저장했습니다. 다시 연결되면 올라갑니다.',
  'quick.failed': '저장하지 못했습니다. 연결을 확인하고 다시 시도하세요.',
  'quick.kept': '메모를 저장하지 못했습니다. 빠른 메모를 다시 열면 쓰던 글이 남아 있습니다.',
  'quick.fromClip': '빠른 메모로 저장',
  'rowMenu.addTo': '다른 페이지에 붙이기…',
  'quick.addTitle': '다른 페이지에 붙이기',
  'quick.findPage': '페이지 찾기',
  'quick.added': '‘{title}’ 페이지에 붙였습니다',
  'quick.cannotAdd': '이 페이지는 편집할 수 없습니다.',
} satisfies Partial<Record<keyof typeof en, string>>
