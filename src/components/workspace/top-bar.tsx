'use client';

import {
  Download,
  Keyboard,
  MoreHorizontal,
  Moon,
  PanelRight,
  Redo2,
  Search,
  Settings2,
  Sun,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui/button';
import { Logo } from '@/components/ui/logo';
import { DropdownMenu, type MenuItem } from '@/components/ui/menu';
import { emit } from '@/lib/bus';
import { cn, modKey, timeAgo } from '@/lib/utils';
import { exportProjectFile } from '@/services/share';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { Screen } from './workspace';

function ProjectName() {
  const name = useProjectStore((s) => s.name);
  const setName = useProjectStore((s) => s.setName);
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const next = draft.trim() || 'Untitled world';
    if (next !== name) setName(next);
    setDraft(null);
  };

  if (draft !== null)
    return (
      <input
        autoFocus
        aria-label="Project name"
        value={draft}
        maxLength={80}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(null);
        }}
        className="h-7 w-52 min-w-0 rounded border border-line-strong bg-raised px-1.5 text-sm font-medium text-ink"
      />
    );
  return (
    <button
      type="button"
      onClick={() => setDraft(name)}
      title="Rename project"
      className="min-w-0 max-w-[220px] truncate rounded border border-transparent px-1.5 py-1 text-sm font-medium text-ink hover:border-line-strong"
    >
      {name}
    </button>
  );
}

function SaveState() {
  const dirty = useProjectStore((s) => s.dirty);
  const lastSavedAt = useProjectStore((s) => s.lastSavedAt);
  return (
    <span className="hidden shrink-0 text-xs text-ink-faint md:inline" aria-live="polite">
      {dirty ? 'Saving…' : lastSavedAt ? `Saved ${timeAgo(lastSavedAt)}` : 'Saved'}
    </span>
  );
}

const exportItems = (): (MenuItem | 'separator')[] => [
  { label: '3D model for Blender and engines', hint: '.glb', onClick: () => emit('export:gltf') },
  { label: '3D model, geometry only', hint: '.obj', onClick: () => emit('export:obj') },
  { label: 'Picture of this view', hint: '.png', onClick: () => emit('viewport:screenshot') },
  'separator',
  {
    label: 'Project to open elsewhere',
    hint: '.atlas3d',
    onClick: () => {
      const store = useProjectStore.getState();
      const record = store.toRecord(null);
      if (!record) return;
      exportProjectFile(record);
      store.log(
        'success',
        'Project exported. Drop the .atlas3d file on Atlas 3D anywhere to open it.',
      );
    },
  },
];

export function TopBar({ screen }: { screen: Screen }) {
  const theme = useUIStore((s) => s.theme);
  const rightOpen = useUIStore((s) => s.rightOpen);
  const sheet = useUIStore((s) => s.sheet);
  const { set, toggleTheme, togglePanel, openPanel } = useUIStore.getState();
  const canUndo = useProjectStore((s) => s.past.length > 0);
  const canRedo = useProjectStore((s) => s.future.length > 0);
  const { undo, redo } = useProjectStore.getState();
  const phone = screen === 'compact';

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Link
          href="/"
          aria-label="Atlas 3D home"
          className="flex shrink-0 items-center gap-2 rounded px-1.5 py-1.5 hover:bg-overlay"
        >
          <Logo size={20} />
        </Link>
        <ProjectName />
        <SaveState />
      </div>

      <button
        type="button"
        onClick={() => set({ paletteOpen: true })}
        aria-label="Search places and commands"
        className={cn(
          'flex h-8 items-center gap-2 rounded border border-line-strong bg-raised px-2.5 text-sm text-ink-faint transition-colors hover:bg-overlay hover:text-ink-muted',
          phone ? 'w-8 justify-center px-0' : 'w-[min(34vw,380px)]',
        )}
      >
        <Search size={14} />
        {!phone && (
          <>
            <span className="flex-1 truncate text-left">Find a place or a command</span>
            <kbd className="hidden font-mono text-2xs md:inline">{modKey} K</kbd>
          </>
        )}
      </button>

      <div className={cn('flex items-center justify-end gap-0.5', !phone && 'flex-1')}>
        <IconButton label="Undo" shortcut={`${modKey} Z`} disabled={!canUndo} onClick={undo}>
          <Undo2 size={16} />
        </IconButton>
        <IconButton label="Redo" shortcut={`${modKey} ⇧ Z`} disabled={!canRedo} onClick={redo}>
          <Redo2 size={16} />
        </IconButton>
        {phone ? (
          <DropdownMenu
            width={272}
            trigger={({ toggle, open, ref }) => (
              <IconButton
                ref={ref}
                label="More"
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={toggle}
              >
                <MoreHorizontal size={18} />
              </IconButton>
            )}
            items={[
              ...exportItems(),
              'separator',
              { label: 'History', onClick: () => openPanel('history') },
              { label: 'Starter worlds', onClick: () => openPanel('worlds') },
              {
                label: theme === 'dark' ? 'Light theme' : 'Dark theme',
                onClick: toggleTheme,
              },
              { label: 'Settings', onClick: () => set({ settingsOpen: true }) },
            ]}
          />
        ) : (
          <>
            <span className="mx-1 h-5 w-px bg-line-strong" aria-hidden />
            <DropdownMenu
              width={284}
              trigger={({ toggle, open, ref }) => (
                <Button ref={ref} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
                  <Download size={14} />
                  Export
                </Button>
              )}
              items={exportItems()}
            />
            <span className="w-1" aria-hidden />
            <IconButton
              label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              onClick={toggleTheme}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </IconButton>
            {screen === 'wide' && (
              <IconButton
                label="Keyboard shortcuts"
                shortcut="?"
                onClick={() => set({ shortcutsOpen: true })}
              >
                <Keyboard size={16} />
              </IconButton>
            )}
            <IconButton label="Settings" onClick={() => set({ settingsOpen: true })}>
              <Settings2 size={16} />
            </IconButton>
            <IconButton
              label="Design and assistant"
              shortcut={`${modKey} I`}
              active={screen === 'wide' ? rightOpen : sheet === 'design' || sheet === 'assistant'}
              onClick={() => togglePanel('right')}
            >
              <PanelRight size={16} />
            </IconButton>
          </>
        )}
      </div>
    </header>
  );
}
