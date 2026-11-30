import { useCallback, useEffect, useState } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { supabase } from '../lib/supabase'

const AndroidPushConfig = registerPlugin('AndroidPushConfig')
const INSTALLATION_KEY = 'agriresq.android-push.installation'
export const isAndroid = Capacitor.getPlatform() === 'android'
let registrationWrite = Promise.resolve()
let signingOut = false

export async function unregisterAndroidPush() {
  if (!isAndroid) return
  const installationId = localStorage.getItem(INSTALLATION_KEY)
  if (!installationId) return
  signingOut = true
  await registrationWrite.catch(() => {})
  const { configured } = await AndroidPushConfig.prepare()
  if (!configured) return
  const { error } = await supabase.rpc('unregister_android_push', { p_installation_id: installationId })
  await Promise.all([
    PushNotifications.removeAllDeliveredNotifications(),
    PushNotifications.unregister(),
  ])
  if (error) console.error('Could not remove the server push registration', error.message)
}

export default function useAndroidPush(user, loading, openFromPush) {
  const [permission, setPermission] = useState('checking')
  const [configured, setConfigured] = useState(false)
  const [tapped, setTapped] = useState(null)
  const userId = user?.id
  const eligible = ['STALL_OPERATOR', 'RESCUE_BUYER'].includes(user?.role)

  useEffect(() => {
    if (!isAndroid) return
    let active = true
    AndroidPushConfig.prepare().then(({ configured }) => {
      if (active) setConfigured(configured)
    }).catch(() => {})
    const listener = PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
      setTapped(notification.data)
    })
    return () => {
      active = false
      listener.then((handle) => handle.remove())
    }
  }, [])

  useEffect(() => {
    if (!tapped || loading || (userId && !user?.role)) return
    setTapped(null)
    if (tapped.recipient_id === userId && /^\d+$/.test(tapped.notification_id)) {
      openFromPush(tapped.notification_id)
    }
  }, [tapped, loading, userId, user?.role, openFromPush])

  const register = useCallback(async (prompt = false) => {
    if (!configured || !eligible || signingOut) return
    try {
      const { receive } = await (prompt ? PushNotifications.requestPermissions() : PushNotifications.checkPermissions())
      if (receive !== 'granted') {
        setPermission(receive === 'denied' ? 'denied' : 'default')
        return
      }
      await PushNotifications.register()
    } catch {
      setPermission('error')
    }
  }, [configured, eligible])

  useEffect(() => {
    if (!configured || !eligible) return
    signingOut = false
    let active = true
    setPermission('checking')
    const listeners = [
      PushNotifications.addListener('registration', ({ value }) => {
        if (!active || signingOut) return
        let installationId = localStorage.getItem(INSTALLATION_KEY)
        if (!installationId) {
          installationId = crypto.randomUUID()
          localStorage.setItem(INSTALLATION_KEY, installationId)
        }

        registrationWrite = registrationWrite.catch(() => {}).then(async () => {
          if (!active || signingOut) return
          const { data: { session } } = await supabase.auth.getSession()
          if (session?.user.id !== userId || signingOut) return
          const { error } = await supabase.rpc('register_android_push', {
            p_installation_id: installationId,
            p_token: value,
          })
          if (active && !signingOut) setPermission(error ? 'error' : 'granted')
        })
        registrationWrite.catch(() => { if (active) setPermission('error') })
      }),
      PushNotifications.addListener('registrationError', () => {
        if (active && !signingOut) setPermission('error')
      }),
    ]
    Promise.all(listeners).then(() => {
      if (active) register()
    }).catch(() => { if (active) setPermission('error') })

    const onVisibility = () => {
      if (!document.hidden) register()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisibility)
      listeners.forEach((listener) => listener.then((handle) => handle.remove()).catch(() => {}))
    }
  }, [configured, eligible, register, userId])

  const enable = useCallback(() => register(true), [register])
  return { supported: configured && eligible, permission, enable }
}
