// Words of the list screens, the sidebar's windows and the calendar since they are built from components/ui (0.30).
export default {
  'lists.loadFailed': "Couldn't load the list.",

  'later.empty': 'Nothing saved for later',
  'later.emptyHint': 'Use “Save for later” on a page, a comment thread or a notification.',
  'later.dueGroup': 'Reminder time has come',
  'later.savedGroup': 'Saved',

  'threads.tabNew': 'New replies',
  'threads.tabAll': 'All',
  'threads.seeAll': 'See all threads',
  'threads.emptyAllHint': 'You follow a thread when you start one or reply in it.',

  'shared.intro':
    'Anyone with a link can read the page without signing in. Sharing a folder publishes every page inside it, except private pages.',
  'shared.empty': 'Nothing is shared on the web',
  'shared.emptyHint': 'Publish a page with the globe button at its top, or “Share to web” in the page menu.',
  'shared.noEndGroup': 'Open with no end date',
  'shared.setEnd': 'Set an end date',
  'shared.changeEnd': 'Change the end date',
  'shared.openGroup': 'Open until a date',
  'shared.closedGroup': 'Not open now',
  'shared.noEnd': 'No end date',
  'shared.withPassword': 'Password set',
  'shared.noPassword': 'No password',
  'shared.copyLink': 'Copy link',
  'shared.more': 'More for {title}',
  'shared.openLink': 'Open the public page',
  'shared.openPage': 'Open in Inkling',
  'shared.stopConfirm': 'Stop sharing “{title}”? Its link stops working at once.',

  'tags.empty': 'No tags yet',
  'tags.emptyHint': 'Type #tag in the text of a page.',
  'tags.allTags': 'All tags',
  'tags.others': 'Other tags',
  'tags.find': 'Find a tag',

  'calendar.filtersOff_one': 'Items to show, {count} hidden',
  'calendar.filtersOff_other': 'Items to show, {count} hidden',
  'calendar.itemCount_one': '{count} item',
  'calendar.itemCount_other': '{count} items',

  'folder.inside_one': '{count} page',
  'folder.inside_other': '{count} pages',
} as const
