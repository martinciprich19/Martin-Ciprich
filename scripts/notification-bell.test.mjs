import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const source = (await readFile(new URL('../app/profile/page.tsx', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const callbackSource = source.slice(
  source.indexOf('  const markAllNotificationsRead = useCallback('),
  source.indexOf('\n\n  useEffect(() => {', source.indexOf('  const markAllNotificationsRead = useCallback(')),
)

function harness({ error = null, wait = null, profileId = 1 } = {}) {
  const state = {
    notifications: [{ id: 'one', read: false }, { id: 'two', read: false }],
    serverNotifications: [{ id: 'one', read: false }, { id: 'two', read: false }],
    calls: 0, error: null, rpcError: error, busy: false, ref: { current: false },
  }
  const mutateNotifications = async (update) => {
    if (update) state.notifications = update(state.notifications)
    else state.notifications = state.serverNotifications.map((item) => ({ ...item }))
  }
  const createClient = () => ({ rpc: async (name) => {
    assert.equal(name, 'mark_notifications_as_read')
    state.calls++
    if (wait) await wait
    if (!state.rpcError) state.serverNotifications = state.serverNotifications.map(item => ({ ...item, read: true }))
    return { error: state.rpcError }
  } })
  const save = new Function(
    'useCallback', 'markingNotificationsRef', 'player', 'setMarkingNotifications',
    'setNotificationReadError', 'mutateNotifications', 'createClient',
    `${callbackSource}\nreturn markAllNotificationsRead`,
  )(
    callback => callback, state.ref, { profile_id: profileId },
    value => { state.busy = value }, value => { state.error = value }, mutateNotifications, createClient,
  )
  return { state, save }
}

test('opening notifications marks the existing entries as read and refreshes the saved state', async () => {
  const { state, save } = harness()
  await save()
  assert.equal(state.calls, 1)
  assert.ok(state.notifications.every(item => item.read))
  assert.ok(state.serverNotifications.every(item => item.read))
  assert.equal(state.error, null)
  assert.equal(state.busy, false)
})

test('failure restores unread state and exposes an error; retry can succeed', async () => {
  const { state, save } = harness({ error: new Error('RPC failed') })
  const originalError = console.error
  console.error = () => {}
  try { await save() } finally { console.error = originalError }
  assert.equal(state.error, 'failed')
  assert.ok(state.notifications.every(item => !item.read))
  assert.equal(state.ref.current, false)
  state.rpcError = null
  await save()
  assert.equal(state.error, null)
  assert.ok(state.notifications.every(item => item.read))
})

test('a missing bulk-read function is reported separately for the administrator', async () => {
  const { state, save } = harness({ error: { code: 'PGRST202', message: 'function not found' } })
  const originalError = console.error
  console.error = () => {}
  try { await save() } finally { console.error = originalError }
  assert.equal(state.error, 'missing-function')
  assert.ok(state.notifications.every(item => !item.read))
  assert.match(source, /scripts\/109_repair_notification_read\.sql/)
})

test('concurrent opens do not start duplicate updates', async () => {
  let release
  const wait = new Promise(resolve => { release = resolve })
  const { state, save } = harness({ wait })
  const first = save()
  await save()
  assert.equal(state.calls, 1)
  release()
  await first
  assert.equal(state.busy, false)
})

test('bell and notification tab trigger the read action and the badge is hidden on that tab', () => {
  const badge = source.match(/const showAlertBadge = ([\s\S]*?)\n  const unreadNotificationBatch/)
  assert.ok(badge)
  const visible = new Function('unreadAlertCount', 'communicationAlertsSeen', 'activeTab', `return ${badge[1]}`)
  assert.equal(visible(2, false, 'overview'), true)
  assert.equal(visible(2, false, 'notifications'), false)
  assert.equal(visible(2, true, 'overview'), false)
  assert.match(source, /function openNotifications\(\) \{\s*setCommunicationAlertsSeen\(true\)\s*void markAllNotificationsRead\(\)/)
  assert.match(source, /activeTab === 'notifications'[\s\S]*?attemptedNotificationBatch\.current !== unreadNotificationBatch[\s\S]*?void markAllNotificationsRead\(\)/)
  assert.match(source, /notificationReadError \? <p role="alert"[\s\S]*?onClick=\{\(\) => void markAllNotificationsRead\(\)\}/)
})

test('league notifications have their own route and separate sidebar item after profile', () => {
  assert.match(source, /label: 'Môj profil'[\s\S]*?label: 'RIVA notifikácie', href: '\/profile\?view=notifications'/)
  assert.match(source, /'RIVA notifikácie': 'notifications'/)
  assert.match(source, /'messages', 'notifications', 'settings'/)
  assert.match(source, /activeTab === 'messages' \|\| activeTab === 'notifications' \? <MessagesView[\s\S]*?category=\{activeTab === 'notifications' \? 'notifications' : 'direct'\}/)
  assert.doesNotMatch(source, /setMessagesCategory|setCategory\('notifications'\)/)
  assert.match(source, /label === 'RIVA notifikácie' && unreadRivaCount > 0/)
  assert.match(source, /const unreadCommunicationCount = unreadMessageCount \+ incomingFriendRequests\.length/)
  assert.match(source, /const unreadRivaCount = notifications\.filter\(\(notification\) => !notification\.read && notification\.type !== 'pair_invitation'\)\.length \+ incomingPairInvitations\.length/)
  assert.match(source, /const unreadAlertCount = unreadCommunicationCount \+ unreadOtherNotificationCount \+ incomingPairInvitations\.length/)
  assert.match(source, /window\.location\.hash === '#messages' \? 'notifications'/)
  assert.match(source, /if \(!user\) \{\s*const next = `\/profile\$\{window\.location\.search\}\$\{window\.location\.hash\}`\s*window\.location\.replace\(`\/auth\/login\?next=\$\{encodeURIComponent\(next\)\}`\)/)
})

test('the bell opens RIVA notifications regardless of unread type', () => {
  const body = source.slice(source.indexOf('  function openNotifications() {'), source.indexOf('\n\n  function markRead('))
  const selected = []
  let marked = 0
  const open = new Function('setCommunicationAlertsSeen', 'markAllNotificationsRead', 'setActiveConversationId', 'setActiveTab',
    `${body}\nreturn openNotifications`)(
    () => {}, () => { marked++ }, value => selected.push(value), value => selected.push(value),
  )
  open()
  assert.deepEqual(selected, [null, 'notifications'])
  assert.equal(marked, 1)
  assert.match(source, /href=\{`\/profile\?view=messages&participantId=\$\{encodeURIComponent\(notification\.senderId\)\}`\}/)
  assert.match(source, /notification\.type === 'friend_request' \? <a href="\/profile\?view=messages"/)
})

test('pair invitations are actionable in RIVA notifications, not duplicated in chat', async () => {
  const chat = await readFile(new URL('../components/friends-chat.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(chat, /fetchIncomingPairInvitations|respondToPairInvitation/)
  assert.match(source, /category === 'notifications' && pairInvitations\.length > 0/)
  assert.match(source, /answerPairInvitation\(invitation, true\)/)
  assert.match(source, /answerPairInvitation\(invitation, false\)/)
})
