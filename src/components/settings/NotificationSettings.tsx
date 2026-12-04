'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/components/ui/Toast';
import { SettingsCard, SettingsRow, Switch, buttonClass, dangerButtonClass } from './SettingsCard';

interface AlertSettings {
  phoneMasked: string | null;
  whatsappOptIn: boolean;
  pushDevices: number;
  whatsappConfigured: boolean;
  pushConfigured: boolean;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;

export function NotificationSettings() {
  const { isAuthenticated } = useAuth();
  const toast = useToast();
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [pushHere, setPushHere] = useState<boolean | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const json = await (await fetch('/api/user/notification-settings')).json();
      if (json?.success) setSettings(json.data);
    } catch {
      // shown as unavailable
    }
    if (!pushSupported()) return setPushHere(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      setPushHere(Boolean(reg && (await reg.pushManager.getSubscription())));
    } catch {
      setPushHere(null);
    }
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
        const cfg = await (await fetch('/api/push/subscribe')).json();
        if (!cfg?.configured || !cfg.publicKey) throw new Error('Push is not set up on this server.');
        if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked in this browser.');
        const reg = await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        const sub =
          (await reg.pushManager.getSubscription()) ||
          (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) as BufferSource }));
        const res = await fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub.toJSON()),
        });
        if (!res.ok) throw new Error('Could not register this browser.');
        toast.success('Push alerts on.');
      } else {
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          await fetch('/api/push/subscribe', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: sub.endpoint }),
          });
          await sub.unsubscribe();
        }
        toast.success('Push alerts off.');
      }
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Could not change push alerts.');
    } finally {
      setBusy(false);
    }
  };

  const saveWhatsApp = async (optIn: boolean) => {
    setBusy(true);
    try {
      const res = await fetch('/api/user/notification-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim() || undefined, whatsappOptIn: optIn }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error);
      toast.success(optIn ? 'WhatsApp alerts on.' : 'WhatsApp alerts off.');
      setPhone('');
      await load();
    } catch (err) {
      toast.error((err as Error).message || 'Could not save.');
    } finally {
      setBusy(false);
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
        label="Push on this browser"
        hint={
          !pushSupported()
            ? 'Not supported in this browser.'
            : settings && !settings.pushConfigured
            ? 'Not available on this server yet.'
            : `${settings?.pushDevices ?? 0} device${settings?.pushDevices === 1 ? '' : 's'} registered.`
        }
      >
        <Switch
          label="Push alerts on this browser"
          checked={Boolean(pushHere)}
          disabled={busy || pushHere === null || !settings?.pushConfigured}
          onChange={togglePush}
        />
      </SettingsRow>

      <SettingsRow
        label="WhatsApp"
        hint={
          settings?.phoneMasked
            ? `Number ${settings.phoneMasked}${settings.whatsappConfigured ? '' : ' · sending not set up yet'}`
            : 'Add a mobile number to receive alerts.'
        }
      >
        <input
          type="tel"
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder={settings?.phoneMasked ? 'Change number' : 'Mobile number'}
          aria-label="WhatsApp mobile number"
          className="w-40 rounded-lg border border-white/10 bg-canvas px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
        />
        {phone.trim() && (
          <button type="button" className={buttonClass} disabled={busy} onClick={() => saveWhatsApp(true)}>
            Save
          </button>
        )}
        <Switch
          label="WhatsApp alerts"
          checked={Boolean(settings?.whatsappOptIn)}
          disabled={busy || !settings}
          onChange={saveWhatsApp}
        />
      </SettingsRow>

      <SettingsRow label="Inbox" hint="Remove every notification in the bell.">
        <button type="button" className={dangerButtonClass} onClick={clearInbox}>
          Clear all
        </button>
      </SettingsRow>
    </SettingsCard>
  );
}
