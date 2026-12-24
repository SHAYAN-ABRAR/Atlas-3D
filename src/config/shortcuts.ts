import { modKey } from '@/lib/utils';

export interface ShortcutDef {
  keys: string;
  label: string;
}

export const SHORTCUT_GROUPS: { title: string; items: ShortcutDef[] }[] = [
  {
    title: 'Project',
    items: [
      { keys: `${modKey} K`, label: 'Find a place or a command' },
      { keys: 'L', label: 'Build a real place' },
      { keys: `${modKey} S`, label: 'Save' },
      { keys: `${modKey} Z`, label: 'Undo' },
      { keys: `${modKey} ⇧ Z`, label: 'Redo' },
      { keys: '?', label: 'This list' },
    ],
  },
  {
    title: 'Camera',
    items: [
      { keys: '1', label: 'Orbit' },
      { keys: '2', label: 'Walk' },
      { keys: '3', label: 'Fly' },
      { keys: 'F', label: 'Show everything' },
      { keys: '⇧ B', label: 'Save this view' },
      { keys: '⇧ F', label: 'Full screen' },
    ],
  },
  {
    title: 'Moving, after a click on the scene',
    items: [
      { keys: 'W A S D', label: 'Move, in every camera' },
      { keys: '⇧', label: 'Faster' },
      { keys: 'Space', label: 'Jump on foot, rise in flight' },
      { keys: 'E Q', label: 'Rise and sink in flight' },
      { keys: 'Esc', label: 'Get the pointer back' },
    ],
  },
  {
    title: 'Studio',
    items: [
      { keys: `${modKey} B`, label: 'Left panel' },
      { keys: `${modKey} I`, label: 'Right panel' },
      { keys: `${modKey} J`, label: 'Activity' },
      { keys: 'M', label: 'Overview map' },
      { keys: 'G', label: 'Grid' },
      { keys: 'P', label: 'Frame timings' },
    ],
  },
];
