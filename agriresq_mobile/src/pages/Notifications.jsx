import PageTitle from '../components/PageTitle'
import { useEffect, useState } from 'react'
import { BackLink } from '../context/BackNavigationContext'
import { api } from '../api/supabaseApi'
import { useNotifications } from '../context/NotificationsContext'
import { isAndroid } from '../hooks/useAndroidPush'
import { formatDateTime } from '../utils/helpers'
import './Notifications.css'

const TYPE_ICONS = {
  IOT_ALERT: '🌡️',
  STATUS_CHANGE: '⚠️',
  AT_RISK_BATCH: '⚠️',
  AT_RISK_LISTING: '⚠️',
  NEW_MESSAGE: '💬',
  MARKETPLACE: '🛒',
  ORDER_UPDATE: '📦',
  PRICE_DROP: '💰',
}

export default function Notifications() {
  const { openNotification, refresh, unread, alertsSupported, alertsPermission, enableAlerts } = useNotifications()
  const [notifs, setNotifs] = useState([])

  const load = () => api.notifications().then(setNotifs).catch(() => setNotifs([]))

  // The provider already listens for new notifications (realtime + refresh) and keeps `unread` current,
  // so reload the full list whenever it changes instead of opening a second subscription.
  useEffect(() => {
    load()
  }, [unread])

  const markAll = async () => {
    await api.markAllRead()
    refresh()
    setNotifs((n) => n.map((x) => ({ ...x, is_read: true })))
  }

  return (
    <div className="app-shell">
      <div className="page page-no-nav notifications">
        <header className="page-title-header">
          <BackLink to="/home" className="back-link">← Back</BackLink>
          <div className="notif-title-row">
            <PageTitle>Notifications</PageTitle>
            <button onClick={markAll} className="mark-read">Mark all read</button>
          </div>
          {alertsSupported && alertsPermission === 'default' && (
            <button type="button" className="alerts-btn" onClick={enableAlerts}>
              {isAndroid ? 'Enable phone notifications with sound' : 'Alert me when the page is in the background'}
            </button>
          )}
          {isAndroid && alertsSupported && alertsPermission === 'error' && (
            <button type="button" className="alerts-btn" onClick={enableAlerts}>Retry phone notification setup</button>
          )}
          {isAndroid && alertsSupported && alertsPermission === 'denied' && (
            <p>Allow AgriResQ notifications in Android settings to receive phone alerts.</p>
          )}
        </header>

        {notifs.length ? (
          notifs.map((n) => (
            <button type="button" key={n.id} className={`notif-card card ${n.is_read ? '' : 'unread'}`} onClick={() => openNotification(n)}>
              <span className="notif-icon">{TYPE_ICONS[n.notification_type] || '🔔'}</span>
              <div>
                <strong>{n.title}</strong>
                <p>{n.message}</p>
                <span className="notif-time">{formatDateTime(n.created_at)}</span>
              </div>
            </button>
          ))
        ) : (
          <div className="empty-state card"><p>No notifications yet.</p></div>
        )}
      </div>
    </div>
  )
}
