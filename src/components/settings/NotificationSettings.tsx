'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import {
  disablePushNotifications,
  enablePushNotifications,
  getCurrentPushSubscription,
  isIosDevice,
  isPushSupported,
  isStandalonePwa,
  pushErrorMessage,
} from '@/lib/client/webPush';
import { SettingsCard, SettingsRow, Switch, buttonClass, dangerButtonClass } from './SettingsCard';

interface AlertSettings {
  pushDevices: number;
  pushConfigured: boolean;
}

export function NotificationSettings() {
  const { isAuthenticated } = useAuth();
  const toast = useToast();
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [pushHere, setPushHere] = useState<boolean | null>(null);
  const [pushPublicKey, setPushPublicKey] = useState<string | null>(null);
  const [iosNeedsInstall, setIosNeedsInstall] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [settingsJson, cfgJson] = await Promise.all([
        fetch('/api/user/notification-settings').then((r) => r.json()).catch(() => null),
        fetch('/api/push/subscribe').then((r) => r.json()).catch(() => null),
      ]);
      if (settingsJson?.success) setSettings(settingsJson.data);
      setPushPublicKey(cfgJson?.configured && cfgJson.publicKey ? cfgJson.publicKey : null);
    } catch {
      // shown as unavailable
    }
    const supported = isPushSupported();
    setIosNeedsInstall(!supported && isIosDevice() && !isStandalonePwa());
    if (!supported) return setPushHere(null);
    setPushHere(Boolean(await getCurrentPushSubscription()));
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    // Loads the saved settings; state is set after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [isAuthenticated, load]);

  const togglePush = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) {
        await enablePushNotifications(pushPublicKey);
        toast.success('Push alerts on.');
      } else {
        await disablePushNotifications();
        toast.success('Push alerts off.');
      }
      await load();
    } catch (err) {
      toast.error(on ? pushErrorMessage(err) : (err as Error).message || 'Could not turn off push alerts.');
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/push/test', { method: 'POST' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Could not send test alert.');
      const { pushSent, pushTotal } = json.data as { pushSent: number; pushTotal: number };
      if (pushSent > 0) {
        toast.success(`Test alert sent to your bell and ${pushSent} push device${pushSent === 1 ? '' : 's'}.`);
      } else if (pushTotal > 0) {
        toast.info('Test alert added to your bell, but push delivery failed.');
      } else {
        toast.info('Test alert added to your bell. Turn on push above for mobile or browser alerts.');
      }
    } catch (err) {
      toast.error((err as Error).message || 'Could not send test alert.');
    } finally {
      setTesting(false);
    }
  };

  const clearInbox = async () => {
    if (!confirm('Delete all notifications in your inbox?')) return;
    const res = await fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'deleteAll' }),
    }).catch(() => null);
    if (res?.ok) toast.success('Inbox cleared.');
    else toast.error('Could not clear notifications.');
  };

  if (!isAuthenticated) {
    return (
      <SettingsCard id="notifications" title="Notifications">
        <SettingsRow label="Sign in to set up allotment alerts." />
      </SettingsCard>
    );
  }

  return (
    <SettingsCard id="notifications" title="Notifications">
      <SettingsRow
        label="Push on this device"
        hint={
          iosNeedsInstall
            ? 'On iPhone or iPad, tap Share → Add to Home Screen, then open IPOLENS from your Home Screen to enable mobile alerts.'
            : !isPushSupported()
            ? 'Not supported in this browser.'
            : settings && !settings.pushConfigured
            ? 'Not available on this server yet.'
            : `${settings?.pushDevices ?? 0} device${settings?.pushDevices === 1 ? '' : 's'} registered.`
        }
      >
        <Switch
          label="Push alerts on this device"
          checked={Boolean(pushHere)}
          disabled={busy || pushHere === null || !settings?.pushConfigured || (!pushHere && !pushPublicKey)}
          onChange={togglePush}
        />
      </SettingsRow>

      <SettingsRow label="Test alert" hint="Send a test notification to your bell and any registered push devices.">
        <button type="button" className={buttonClass} disabled={testing} onClick={sendTest}>
          {testing ? 'Sending…' : 'Send test'}
        </button>
      </SettingsRow>

      <SettingsRow label="Inbox" hint="Remove every notification in the bell.">
        <button type="button" className={dangerButtonClass} onClick={clearInbox}>
          Clear all
        </button>
      </SettingsRow>
    </SettingsCard>
  );
}
