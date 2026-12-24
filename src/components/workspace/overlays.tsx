'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { SelectField } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { HOSTED_ASSISTANT_URL, OLLAMA_DEFAULT_MODEL, OLLAMA_DEFAULT_URL } from '@/config/constants';
import { SHORTCUT_GROUPS } from '@/config/shortcuts';
import { useChatStore } from '@/stores/chat-store';
import { useUIStore, type Theme } from '@/stores/ui-store';

export function ShortcutsOverlay() {
  const open = useUIStore((s) => s.shortcutsOpen);
  const { set } = useUIStore.getState();
  return (
    <Dialog
      open={open}
      onClose={() => set({ shortcutsOpen: false })}
      title="Keyboard shortcuts"
      className="sm:max-w-2xl"
    >
      <div className="grid grid-cols-1 gap-x-10 gap-y-6 p-5 sm:grid-cols-2">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title}>
            <h3 className="border-b border-line pb-1.5 text-sm font-semibold text-ink">
              {group.title}
            </h3>
            <dl>
              {group.items.map((item) => (
                <div key={item.label} className="flex h-8 items-center justify-between gap-4">
                  <dt className="text-sm text-ink-muted">{item.label}</dt>
                  <dd className="flex gap-1">
                    {item.keys.split(' ').map((k, i) => (
                      <Kbd key={i}>{k}</Kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}

function AssistantSettings() {
  const ollamaUrl = useUIStore((s) => s.ollamaUrl);
  const ollamaModel = useUIStore((s) => s.ollamaModel);
  const { set } = useUIStore.getState();
  const checkStatus = useChatStore((s) => s.checkStatus);
  const status = useChatStore((s) => s.status);
  const hosted = useChatStore((s) => s.endpoint) === HOSTED_ASSISTANT_URL;
  const [testing, setTesting] = useState(false);
  const command = `ollama run ${ollamaModel || OLLAMA_DEFAULT_MODEL}`;

  return (
    <section className="space-y-3 border-t border-line pt-4">
      <h3 className="text-sm font-semibold text-ink">Assistant</h3>
      <label className="block">
        <span className="mb-1 block text-xs text-ink-muted">Server address</span>
        <Input
          value={ollamaUrl}
          placeholder={OLLAMA_DEFAULT_URL}
          spellCheck={false}
          onChange={(e) => set({ ollamaUrl: e.target.value })}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-ink-muted">Model</span>
        <Input
          value={ollamaModel}
          placeholder={OLLAMA_DEFAULT_MODEL}
          spellCheck={false}
          onChange={(e) => set({ ollamaModel: e.target.value })}
        />
      </label>
      <div className="flex items-center gap-3">
        <Button
          disabled={testing}
          onClick={async () => {
            setTesting(true);
            await checkStatus();
            setTesting(false);
          }}
        >
          {testing ? 'Testing' : 'Test connection'}
        </Button>
        <span className="text-xs text-ink-muted" role="status">
          {status === 'online' && (
            <span className="text-ok">
              {hosted ? 'Connected to the hosted assistant' : 'Connected to Ollama'}
            </span>
          )}
          {status === 'offline' && (
            <span className="text-warn">No answer. Common requests still work without it.</span>
          )}
          {status === 'model-missing' && (
            <span className="text-warn">Connected, but this model is not there</span>
          )}
          {status === 'unknown' && 'Not tested yet'}
        </span>
      </div>
      <p className="text-xs text-ink-muted">
        {hosted
          ? 'This site provides the assistant, so there is nothing to set up. To keep every message on your own machine, run Ollama and enter its address above:'
          : 'With Ollama running on this machine, messages stay here unless you choose one of its cloud models. Start it with:'}{' '}
        <code className="break-all rounded bg-raised px-1 py-0.5 font-mono text-2xs text-ink">
          {command}
        </code>
      </p>
    </section>
  );
}

export function SettingsDialog() {
  const open = useUIStore((s) => s.settingsOpen);
  const theme = useUIStore((s) => s.theme);
  const autoQuality = useUIStore((s) => s.autoQuality);
  const { set, setTheme } = useUIStore.getState();

  return (
    <Dialog open={open} onClose={() => set({ settingsOpen: false })} title="Settings">
      <div className="space-y-4 p-4">
        <SelectField<Theme>
          label="Theme"
          value={theme}
          options={[
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
          onChange={setTheme}
        />
        <Switch
          label="Lower the quality when frames get slow"
          checked={autoQuality}
          onChange={(v) => set({ autoQuality: v })}
        />
        <AssistantSettings />
      </div>
    </Dialog>
  );
}
