import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../api/supabaseApi'
import { useAuth } from './AuthContext'
import usePolling from '../hooks/usePolling'
import useAndroidPush, { isAndroid } from '../hooks/useAndroidPush'
import { alertDeviceId } from '../utils/sensorAlert'

const NotificationsContext = createContext({
  unread: 0,
  unreadMessages: 0,
  toast: null,
  dismissToast() {},
  openNotification() {},
  acknowledgeThread() {},
  refresh() {},
  alertsSupported: false,
  alertsPermission: 'denied',
  enableAlerts() {},
})

const canNotify = () => typeof window !== 'undefined' && window.isSecureContext && 'Notification' in window

/**
 * Keeps the unread count live and announces new notifications (new batch listed, new message ...)
 * as an in-app banner. Android push delivery runs on the server. Browser alerts depend on
 * page visibility and permission. Realtime updates use a 20-second refresh as a fallback.
 */
export function NotificationsProvider({ children }) {
  const { user, loading } = useAuth()
  const navigate = useNavigate()
  const [items, setItems] = useState([])
  const [toast, setToast] = useState(null)
  const [permission, setPermission] = useState(canNotify() ? Notification.permission : 'denied')
  // ids already announced; null until the first load, so notifications that were already unread stay quiet
  const announced = useRef(null)
  const initialized = useRef(false)
  const refreshVersion = useRef(0)
  const userId = user?.id

  const openNotification = useCallback(async (n) => {
    setToast(null)
    if (!n.is_read) {
      setItems((cur) => cur.filter((x) => x.id !== n.id))
      api.acknowledgeNotif(n.id).catch(() => {})
    }
    if (n.notification_type === 'NEW_MESSAGE') {
      return navigate(n.thread_id ? `/chat/${n.thread_id}` : '/messages')
    }
    if (n.notification_type === 'IOT_ALERT') {
      const deviceId = alertDeviceId(n)
      const iotAlert = { device_id: deviceId, product_id: n.product_id, message: n.message }
      return navigate(deviceId ? `/devices/${deviceId}` : '/devices', { state: { iotAlert } })
    }
    if (n.notification_type === 'AT_RISK_BATCH' && n.product_id) {
      return navigate(`/batch/${n.product_id}#rescue-discount`)
    }
    if (['MARKETPLACE', 'PRICE_DROP', 'AT_RISK_LISTING'].includes(n.notification_type) && n.product_id) {
      try {
        const listing = await api.getListingByProduct(n.product_id)
        if (listing?.id) return navigate(`/produce/${listing.id}`)
      } catch {
        /* the listing is gone: fall through to the marketplace */
      }
      return navigate('/marketplace')
    }
    return navigate('/notifications')
  }, [navigate])

  const openFromPush = useCallback(async (id) => {
    try {
      const notification = await api.getNotification(id)
      if (notification) return openNotification(notification)
    } catch {
      // Keep the inbox reachable when the notification was removed or the phone is offline.
    }
    navigate('/notifications')
  }, [navigate, openNotification])
  const { supported: androidSupported, permission: androidPermission, enable: enableAndroidAlerts } =
    useAndroidPush(user, loading, openFromPush)

  const announce = useCallback((n) => {
    if (!announced.current) announced.current = new Set()
    if (announced.current.has(n.id)) return
    announced.current.add(n.id)
    setToast(n)
    if (!isAndroid && canNotify() && Notification.permission === 'granted' && document.hidden) {
      try {
        const notification = new Notification(n.title, { body: n.message, tag: `agriresq-${n.id}` })
        notification.onclick = () => {
          window.focus()
          openNotification(n)
        }
      } catch {
        /* some browsers only allow this from a service worker */
      }
    }
  }, [openNotification])

  const refresh = useCallback(async () => {
    if (!userId) return
    const version = ++refreshVersion.current
    const rows = await api.unreadNotifications()
    if (version !== refreshVersion.current) return
    setItems(rows)
    if (!initialized.current) {
      announced.current = new Set([...rows.map((r) => r.id), ...(announced.current || [])])
      initialized.current = true
      return
    }
    rows.slice().reverse().forEach(announce)
  }, [userId, announce])

  useEffect(() => {
    refreshVersion.current++
    announced.current = null
    initialized.current = false
    setItems([])
    setToast(null)
  }, [userId])

  usePolling(refresh, 20000, { enabled: !!userId })

  useEffect(() => {
    if (!userId) return undefined
    return api.subscribeNotifications(userId, () => {
      refresh().catch((err) => console.error('Failed to refresh notifications after realtime event', err))
    })
  }, [userId, refresh])

  const acknowledgeThread = useCallback(async (threadId, through) => {
    const matchesThread = (n) => n?.notification_type === 'NEW_MESSAGE' && String(n.thread_id) === String(threadId)
    const acknowledged = (n) => matchesThread(n) && (!through || n.created_at <= through)
    const clearLocal = () => {
      refreshVersion.current++
      setItems((items) => items.filter((n) => !acknowledged(n)))
      setToast((current) => acknowledged(current) ? null : current)
    }
    // A successful archive already excludes the conversation from the unread query.
    if (!through) clearLocal()
    try {
      await api.acknowledgeThreadMessages(threadId, through)
      clearLocal()
    } finally {
      refresh().catch((err) => console.error('Could not refresh notifications', err))
    }
  }, [refresh])

  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(null), 7000)
    return () => clearTimeout(t)
  }, [toast])

  const enableAlerts = useCallback(async () => {
    if (!canNotify()) return
    setPermission(await Notification.requestPermission())
  }, [])

  const value = useMemo(() => ({
    unread: items.length,
    unreadMessages: items.filter((n) => n.notification_type === 'NEW_MESSAGE').length,
    toast,
    dismissToast: () => setToast(null),
    openNotification,
    acknowledgeThread,
    refresh,
    alertsSupported: isAndroid ? androidSupported : canNotify(),
    alertsPermission: isAndroid ? androidPermission : permission,
    enableAlerts: isAndroid ? enableAndroidAlerts : enableAlerts,
  }), [items, toast, openNotification, acknowledgeThread, refresh, permission, enableAlerts,
    androidSupported, androidPermission, enableAndroidAlerts])

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>
}

export const useNotifications = () => useContext(NotificationsContext)
