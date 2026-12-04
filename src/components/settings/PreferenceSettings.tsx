'use client';

import { useState } from 'react';
import { setAutoRefresh, setReduceMotion } from '@/lib/client/preferences';
import { SettingsCard, SettingsRow, Switch } from './SettingsCard';

/** Initial values come from this browser's cookies, read by the server-rendered settings page. */
export function PreferenceSettings({ initialAutoRefresh, initialReduceMotion }: { initialAutoRefresh: boolean; initialReduceMotion: boolean }) {
  const [autoRefresh, setAuto] = useState(initialAutoRefresh);
  const [reduceMotion, setMotion] = useState(initialReduceMotion);

  return (
    <SettingsCard id="market-data" title="Market data & accessibility">
      <SettingsRow label="Auto-refresh dashboards" hint="Update the IPO radar every minute while the tab is open.">
        <Switch
          label="Auto-refresh dashboards"
          checked={autoRefresh}
          onChange={(on) => {
            setAuto(on);
            setAutoRefresh(on);
          }}
        />
      </SettingsRow>
      <SettingsRow label="Reduce motion" hint="Turn off animations and transitions.">
        <Switch
          label="Reduce motion"
          checked={reduceMotion}
          onChange={(on) => {
            setMotion(on);
            setReduceMotion(on);
          }}
        />
      </SettingsRow>
    </SettingsCard>
  );
}
