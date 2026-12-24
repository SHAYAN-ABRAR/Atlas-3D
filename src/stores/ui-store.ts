import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { OLLAMA_DEFAULT_MODEL, OLLAMA_DEFAULT_URL, type QualityLevel } from '@/config/constants';
import { STORAGE_PREFIX } from '@/config/constants';
import type { CameraBookmark } from '@/types/project';

export type Theme = 'dark' | 'light';
export type CameraMode = 'orbit' | 'walk' | 'fly';
export type LeftTab = 'layers' | 'place' | 'worlds' | 'history';
export type RightTab = 'design' | 'assistant';
export type BottomTab = 'console' | 'performance' | 'generation';
export type PanelId = LeftTab | RightTab;

/** Work in progress that the studio shows as a line of text with a way out. */
export interface Task {
  label: string;
  cancel: () => void;
}

/** Room for panels beside the viewport. Below this they open over it, one at a time. */
export const WIDE_QUERY = '(min-width: 1100px)';
/** Phones start on the light setting; anyone can raise it under Display. */
const firstQuality = (): QualityLevel =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse) and (max-width: 900px)').matches
    ? 'mobile'
    : 'balanced';
const isWide = () => typeof window === 'undefined' || window.matchMedia(WIDE_QUERY).matches;
const isRight = (id: PanelId): id is RightTab => id === 'design' || id === 'assistant';

export interface LayerVisibility {
  terrain: boolean;
  water: boolean;
  roads: boolean;
  buildings: boolean;
  vegetation: boolean;
  traffic: boolean;
  effects: boolean;
}

interface UIStore {
  theme: Theme;
  // Layout
  leftOpen: boolean;
  rightOpen: boolean;
  bottomOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  leftTab: LeftTab;
  rightTab: RightTab;
  bottomTab: BottomTab;
  // Viewport
  cameraMode: CameraMode;
  showGrid: boolean;
  showGizmo: boolean;
  showMinimap: boolean;
  showPerf: boolean;
  showTuning: boolean;
  quality: QualityLevel;
  autoQuality: boolean;
  bookmarks: CameraBookmark[];
  layers: LayerVisibility;
  /** First-use hint for the orbit camera has been shown. */
  hintSeen: boolean;
  // Overlays (transient — not persisted)
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  settingsOpen: boolean;
  placeOpen: boolean;
  /** Search the place dialog runs as it opens. */
  placeQuery: string;
  /** The one panel open over the viewport on smaller screens. */
  sheet: PanelId | null;
  task: Task | null;
  // AI settings
  ollamaUrl: string;
  ollamaModel: string;

  setTheme: (t: Theme) => void;
  toggleTheme: () => void;
  set: (partial: Partial<UIStore>) => void;
  togglePanel: (which: 'left' | 'right' | 'bottom') => void;
  /** Shows a panel wherever this screen has room for it. */
  openPanel: (id: PanelId) => void;
  toggleLayer: (layer: keyof LayerVisibility) => void;
  addBookmark: (b: CameraBookmark) => void;
  removeBookmark: (id: string) => void;
}

export const useUIStore = create<UIStore>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      leftOpen: true,
      rightOpen: true,
      bottomOpen: false,
      leftWidth: 272,
      rightWidth: 300,
      bottomHeight: 184,
      leftTab: 'layers',
      rightTab: 'design',
      bottomTab: 'console',
      cameraMode: 'orbit',
      showGrid: false,
      showGizmo: false,
      showMinimap: true,
      showPerf: false,
      showTuning: false,
      quality: firstQuality(),
      autoQuality: true,
      bookmarks: [],
      layers: {
        terrain: true,
        water: true,
        roads: true,
        buildings: true,
        vegetation: true,
        traffic: true,
        effects: true,
      },
      hintSeen: false,
      paletteOpen: false,
      shortcutsOpen: false,
      settingsOpen: false,
      placeOpen: false,
      placeQuery: '',
      sheet: null,
      task: null,
      ollamaUrl: OLLAMA_DEFAULT_URL,
      ollamaModel: OLLAMA_DEFAULT_MODEL,

      setTheme: (theme) => {
        set({ theme });
        if (typeof document !== 'undefined') {
          document.documentElement.classList.toggle('dark', theme === 'dark');
        }
      },
      toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
      set: (partial) => set(partial),
      togglePanel: (which) =>
        set((s) => {
          if (which === 'bottom') return { bottomOpen: !s.bottomOpen };
          if (isWide())
            return which === 'left' ? { leftOpen: !s.leftOpen } : { rightOpen: !s.rightOpen };
          const id = which === 'left' ? s.leftTab : s.rightTab;
          return { sheet: s.sheet === id ? null : id };
        }),
      openPanel: (id) =>
        set({
          ...(isRight(id) ? { rightTab: id } : { leftTab: id }),
          ...(!isWide() ? { sheet: id } : isRight(id) ? { rightOpen: true } : { leftOpen: true }),
        }),
      toggleLayer: (layer) =>
        set((s) => ({ layers: { ...s.layers, [layer]: !s.layers[layer] } })),
      addBookmark: (b) => set((s) => ({ bookmarks: [...s.bookmarks, b].slice(-12) })),
      removeBookmark: (id) =>
        set((s) => ({ bookmarks: s.bookmarks.filter((x) => x.id !== id) })),
    }),
    {
      name: `${STORAGE_PREFIX}ui`,
      storage: createJSONStorage(() => localStorage),
      version: 3,
      migrate: (persisted, version) => {
        const s = persisted as Partial<UIStore>;
        if (version < 3) {
          // The layout changed: renamed panels, and helpers that start out hidden.
          const renamed: Record<string, LeftTab> = { scene: 'layers', assets: 'place', history: 'history' };
          s.leftTab = renamed[s.leftTab ?? ''] ?? 'layers';
          Object.assign(s, {
            bottomOpen: false,
            showGrid: false,
            showGizmo: false,
            leftWidth: 272,
            rightWidth: 300,
          });
        }
        // Retired default models: replace with the current default so a
        // shipped default change reaches existing browsers. A model the
        // user typed in Settings themselves is never one of these.
        const retired = ['kimi-k2.6:cloud', 'deepseek-v3.1:671b', 'qwen3.5:397b-cloud', 'glm-5.1:cloud'];
        if (s.ollamaModel && retired.includes(s.ollamaModel)) {
          s.ollamaModel = OLLAMA_DEFAULT_MODEL;
        }
        return s;
      },
      partialize: (s) => ({
        theme: s.theme,
        leftOpen: s.leftOpen,
        rightOpen: s.rightOpen,
        bottomOpen: s.bottomOpen,
        leftWidth: s.leftWidth,
        rightWidth: s.rightWidth,
        bottomHeight: s.bottomHeight,
        leftTab: s.leftTab,
        rightTab: s.rightTab,
        bottomTab: s.bottomTab,
        showGrid: s.showGrid,
        showGizmo: s.showGizmo,
        showMinimap: s.showMinimap,
        showPerf: s.showPerf,
        quality: s.quality,
        autoQuality: s.autoQuality,
        bookmarks: s.bookmarks,
        hintSeen: s.hintSeen,
        ollamaUrl: s.ollamaUrl,
        ollamaModel: s.ollamaModel,
      }),
    },
  ),
);
