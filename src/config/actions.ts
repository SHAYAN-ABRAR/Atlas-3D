import { LIGHTING_PRESETS } from '@/config/constants';
import { WORLD_TEMPLATES } from '@/config/world-templates';
import { emit, viewportRuntime } from '@/lib/bus';
import { modKey, uid } from '@/lib/utils';
import { applyCommands } from '@/services/commands';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type { LightingPreset } from '@/types/world';

export interface AppAction {
  id: string;
  title: string;
  group: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

/** Single registry powering the command palette and shortcut hints. */
export function buildActions(): AppAction[] {
  const ui = () => useUIStore.getState();
  const project = () => useProjectStore.getState();

  const actions: AppAction[] = [
    // Places
    {
      id: 'place', title: 'Build a real place', group: 'Places', shortcut: 'L',
      keywords: 'location map search city address coordinates latitude longitude openstreetmap',
      run: () => ui().set({ placeOpen: true, placeQuery: '' }),
    },
    // Project
    {
      id: 'save', title: 'Save project', group: 'Project', shortcut: `${modKey} S`,
      run: () => window.dispatchEvent(new Event('atlas:save-now')),
    },
    {
      id: 'undo', title: 'Undo', group: 'Project', shortcut: `${modKey} Z`,
      run: () => project().undo(),
    },
    {
      id: 'redo', title: 'Redo', group: 'Project', shortcut: `${modKey} ⇧ Z`,
      run: () => project().redo(),
    },
    {
      id: 'reseed', title: 'New variation', group: 'Project', keywords: 'shuffle seed random regenerate',
      run: () => applyCommands([{ action: 'reseed' }]),
    },
    // Camera
    {
      id: 'cam-orbit', title: 'Orbit camera', group: 'Camera', shortcut: '1',
      run: () => ui().set({ cameraMode: 'orbit' }),
    },
    {
      id: 'cam-walk', title: 'Walk', group: 'Camera', shortcut: '2', keywords: 'first person wasd',
      run: () => ui().set({ cameraMode: 'walk' }),
    },
    {
      id: 'cam-fly', title: 'Fly', group: 'Camera', shortcut: '3',
      run: () => ui().set({ cameraMode: 'fly' }),
    },
    {
      id: 'cam-frame', title: 'Show everything', group: 'Camera', shortcut: 'F', keywords: 'fit frame zoom home reset',
      run: () => emit('camera:frame'),
    },
    {
      id: 'cam-flythrough', title: 'Fly-through tour', group: 'Camera', keywords: 'cinematic movie',
      run: () => emit('camera:flythrough'),
    },
    {
      id: 'cam-bookmark', title: 'Save this view', group: 'Camera', shortcut: '⇧ B', keywords: 'bookmark',
      run: () => {
        const { cameraPosition: [x, y, z], cameraTarget, cameraHeading, cameraPitch } = viewportRuntime;
        // On foot and in flight there is no target, so aim along the view.
        const flat = Math.cos(cameraPitch) * 40;
        const name = `View ${ui().bookmarks.length + 1}`;
        ui().addBookmark({
          id: uid('bm'),
          name,
          position: [x, y, z],
          target: cameraTarget
            ? [...cameraTarget]
            : [
                x + Math.sin(cameraHeading) * flat,
                y + Math.sin(cameraPitch) * 40,
                z + Math.cos(cameraHeading) * flat,
              ],
        });
        project().log('success', `Saved as ${name}`);
      },
    },
    {
      id: 'cam-north', title: 'Face north', group: 'Camera', keywords: 'compass rotate reset',
      run: () => emit('camera:north'),
    },
    {
      id: 'screenshot', title: 'Save a picture (PNG)', group: 'Export', keywords: 'screenshot capture image',
      run: () => emit('viewport:screenshot'),
    },
    {
      id: 'export-gltf', title: 'Export 3D model (GLB)', group: 'Export', keywords: 'gltf model 3d',
      run: () => emit('export:gltf'),
    },
    {
      id: 'export-obj', title: 'Export 3D model (OBJ)', group: 'Export', keywords: 'wavefront model',
      run: () => emit('export:obj'),
    },
    {
      id: 'fullscreen', title: 'Full screen', group: 'View', shortcut: '⇧ F',
      run: () => emit('viewport:fullscreen'),
    },
    // View
    {
      id: 'toggle-left', title: 'Toggle left panel', group: 'View', shortcut: `${modKey} B`,
      run: () => ui().togglePanel('left'),
    },
    {
      id: 'toggle-right', title: 'Toggle right panel', group: 'View', shortcut: `${modKey} I`,
      run: () => ui().togglePanel('right'),
    },
    {
      id: 'toggle-bottom', title: 'Toggle activity', group: 'View', shortcut: `${modKey} J`, keywords: 'console performance generation log',
      run: () => ui().togglePanel('bottom'),
    },
    {
      id: 'toggle-grid', title: 'Toggle grid', group: 'View', shortcut: 'G',
      run: () => ui().set({ showGrid: !ui().showGrid }),
    },
    {
      id: 'toggle-minimap', title: 'Toggle overview map', group: 'View', shortcut: 'M', keywords: 'minimap',
      run: () => ui().set({ showMinimap: !ui().showMinimap }),
    },
    {
      id: 'toggle-perf', title: 'Toggle frame timings', group: 'View', shortcut: 'P', keywords: 'fps stats performance overlay',
      run: () => ui().set({ showPerf: !ui().showPerf }),
    },
    {
      id: 'toggle-gizmo', title: 'Toggle axis gizmo', group: 'View', keywords: 'axis helper',
      run: () => ui().set({ showGizmo: !ui().showGizmo }),
    },
    {
      id: 'toggle-tuning', title: 'Toggle lens tuning', group: 'View', keywords: 'advanced leva debug fov field of view',
      run: () => ui().set({ showTuning: !ui().showTuning }),
    },
    {
      id: 'toggle-theme', title: 'Switch light or dark theme', group: 'View', keywords: 'appearance mode',
      run: () => ui().toggleTheme(),
    },
    {
      id: 'settings', title: 'Open settings', group: 'View', keywords: 'preferences ollama',
      run: () => ui().set({ settingsOpen: true }),
    },
    {
      id: 'shortcuts', title: 'Keyboard shortcuts', group: 'Help', shortcut: '?',
      run: () => ui().set({ shortcutsOpen: true }),
    },
  ];

  for (const t of WORLD_TEMPLATES) {
    actions.push({
      id: `gen-${t.id}`,
      title: t.name,
      group: 'Starter worlds',
      keywords: `generate ${t.keywords.join(' ')}`,
      run: () => applyCommands([{ action: 'generate_world', template: t.id }]),
    });
  }
  for (const key of Object.keys(LIGHTING_PRESETS) as LightingPreset[]) {
    actions.push({
      id: `light-${key}`,
      title: LIGHTING_PRESETS[key].label,
      group: 'Light',
      keywords: 'lighting sun sky mood atmosphere',
      run: () => applyCommands([{ action: 'set_lighting', preset: key }]),
    });
  }
  return actions;
}
