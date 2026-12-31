// Words of the shared parts (components/ui) and of the screens built from them first.
export default {
  'ui.help': 'More about: {about}',

  'home.search': 'Search',

  'due.emptyHint': 'Add a task above, or write a date after a checklist item in any page.',
  'due.showEarlier': 'Show {count} more',
  'due.helpTitle': 'Where tasks come from',

  'activity.filters': 'Filters',
  'activity.filtersOn': 'Filters, {count} on',
  'activity.reset': 'Clear filters',
  'activity.openPage': 'Open page',
  'activity.details': '{title}, {who}: {what}',
  'activity.none': 'No changes yet',
  'activity.noneHint': 'Edits by people and AI show up here.',

  'settings.signIn': 'Signing in',
  'settings.change': 'Change',
  'settings.passwordRow': 'Password',
  'settings.passwordRowHint': 'Changing it signs out every other device.',
  'settings.passwordTemporary': 'This is a temporary password from an admin. Choose your own.',
  'settings.passwordNoMail': 'This server sends no email, so there is no reset email if you forget it. An admin can give you a new one.',
  'share.linkLabel': 'Public link',
  'settings.aiApps': 'AI apps',
  'settings.aiAppsDesc': 'What Claude and other apps may read and write here.',
  'settings.manage': 'Manage',
  'ical.shortDesc': 'Anyone with the link can read your dates and tasks.',
} as const
