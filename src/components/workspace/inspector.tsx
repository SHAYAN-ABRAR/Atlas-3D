'use client';

import { Dices } from 'lucide-react';
import { IconButton } from '@/components/ui/button';
import { Section } from '@/components/ui/section';
import { SelectField } from '@/components/ui/select';
import { SliderField, type SliderFieldProps } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import {
  BUILDING_STYLES,
  LIGHTING_PRESETS,
  MATERIAL_OVERRIDES,
  QUALITY_LEVELS,
  VEGETATION_STYLES,
  type QualityLevel,
} from '@/config/constants';
import { useProjectStore, type WorldPatch } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';
import type {
  BuildingStyle,
  CityLayout,
  LightingPreset,
  MaterialOverride,
  ParticleMode,
  TerrainStyle,
  VegetationStyle,
} from '@/types/world';

/**
 * Slider wrapper that produces exactly one undo step per drag, key press or
 * typed value. A snapshot waits while the control has focus.
 */
function WorldSlider({
  patch,
  ...props
}: Omit<SliderFieldProps, 'onChange'> & { patch: (v: number) => WorldPatch }) {
  const { updateWorld, beginTransient, endTransient } = useProjectStore.getState();
  const step = () => {
    endTransient(props.label);
    beginTransient();
  };
  return (
    <div
      onFocus={beginTransient}
      onPointerUp={step}
      onKeyUp={(e) => /^(Arrow|Page|Home|End)/.test(e.key) && step()}
      // Bubbles up after the field has written a typed value.
      onBlur={() => endTransient(props.label)}
    >
      <SliderField
        {...props}
        onChange={(v) => updateWorld(patch(v), props.label, { commit: false })}
      />
    </div>
  );
}

const PERCENT = { scale: 100, unit: '%' } as const;

const TERRAINS: Record<TerrainStyle, string> = {
  flat: 'Flat',
  plains: 'Plains',
  rolling: 'Rolling hills',
  mountains: 'Mountains',
  islands: 'Islands',
  canyon: 'Canyon',
};
const LAYOUTS: Record<CityLayout, string> = { grid: 'Grid', radial: 'Radial', organic: 'Organic' };
const WEATHER: Record<ParticleMode, string> = {
  none: 'None',
  rain: 'Rain',
  snow: 'Snow',
  fireflies: 'Fireflies',
  embers: 'Embers',
};

const optionsOf = <T extends string>(names: Record<T, string | { label: string }>) =>
  (Object.entries(names) as [T, string | { label: string }][]).map(([value, name]) => ({
    value,
    label: typeof name === 'string' ? name : name.label,
  }));

const Note = ({ children }: { children: React.ReactNode }) => (
  <p className="text-xs text-ink-faint">{children}</p>
);

export function Inspector() {
  const world = useProjectStore((s) => s.world);
  const { updateWorld } = useProjectStore.getState();
  const place = world.map.enabled ? world.map.analysis?.geo : undefined;

  return (
    <div className="pb-6">
      <Section title="World" id="sec-world">
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-ink-muted">Seed</span>
          <span className="flex items-center gap-1">
            <span className="font-mono text-2xs tabular-nums text-ink">{world.seed}</span>
            <IconButton
              label="New variation"
              side="left"
              size="icon-sm"
              onClick={() => updateWorld({ seed: Math.floor(Math.random() * 2 ** 31) }, 'New seed')}
            >
              <Dices size={15} />
            </IconButton>
          </span>
        </div>
        {place && (
          <Note>
            Streets, outlines and hills are real. The seed only varies what the map leaves out.
          </Note>
        )}
      </Section>

      <Section title="Ground and water" id="sec-terrain">
        {place ? (
          <WorldSlider
            label="Height exaggeration"
            value={world.map.exaggeration ?? 1}
            min={0.5}
            max={4}
            step={0.1}
            unit="×"
            digits={1}
            patch={(v) => ({ map: { exaggeration: v } })}
          />
        ) : (
          <>
            <SelectField<TerrainStyle>
              label="Terrain"
              value={world.terrain.style}
              options={optionsOf(TERRAINS)}
              onChange={(v) => updateWorld({ terrain: { style: v } }, `Terrain: ${TERRAINS[v]}`)}
            />
            <WorldSlider
              label="Elevation"
              value={world.terrain.amplitude}
              min={2}
              max={80}
              step={1}
              unit=" m"
              patch={(v) => ({ terrain: { amplitude: v } })}
            />
            <WorldSlider
              label="Water level"
              value={world.terrain.waterLevel}
              min={0}
              max={0.7}
              {...PERCENT}
              patch={(v) => ({ terrain: { waterLevel: v } })}
            />
            <WorldSlider
              label="Rivers"
              value={world.terrain.rivers}
              min={0}
              max={5}
              step={1}
              patch={(v) => ({ terrain: { rivers: Math.round(v) } })}
            />
          </>
        )}
        <Switch
          label="Water"
          checked={world.water.enabled}
          onChange={(v) => updateWorld({ water: { enabled: v } }, v ? 'Fill water' : 'Drain water')}
        />
      </Section>

      <Section title="Buildings" id="sec-buildings">
        <Switch
          label={place ? 'Buildings and streets' : 'Build a city'}
          checked={world.city.enabled}
          onChange={(v) =>
            updateWorld({ city: { enabled: v } }, v ? 'Build the city' : 'Clear the city')
          }
        />
        <SelectField<BuildingStyle>
          label="Architecture"
          value={world.city.style}
          options={optionsOf(BUILDING_STYLES)}
          onChange={(v) =>
            updateWorld({ city: { style: v } }, `Architecture: ${BUILDING_STYLES[v].label}`)
          }
        />
        {!place && (
          <>
            <SelectField<CityLayout>
              label="Layout"
              value={world.city.layout}
              options={optionsOf(LAYOUTS)}
              onChange={(v) => updateWorld({ city: { layout: v } }, `Layout: ${LAYOUTS[v]}`)}
            />
            <WorldSlider
              label="Density"
              value={world.city.density}
              min={0.05}
              max={1}
              {...PERCENT}
              patch={(v) => ({ city: { density: v } })}
            />
          </>
        )}
        <WorldSlider
          label={place ? 'Tallest guessed height' : 'Most floors'}
          value={world.city.maxFloors}
          min={1}
          max={40}
          step={1}
          unit={place ? ' floors' : ''}
          patch={(v) => ({ city: { maxFloors: Math.round(v) } })}
        />
        {place ? (
          <Note>
            For buildings whose height nobody has mapped. Mapped heights stay as they are.
          </Note>
        ) : (
          <WorldSlider
            label="City size"
            value={world.city.extent}
            min={0.15}
            max={0.9}
            {...PERCENT}
            patch={(v) => ({ city: { extent: v } })}
          />
        )}
      </Section>

      <Section title="Streets" id="sec-roads" defaultOpen={false}>
        <WorldSlider
          label="Width"
          value={world.roads.widthScale}
          min={0.4}
          max={3}
          unit="×"
          digits={2}
          patch={(v) => ({ roads: { widthScale: v } })}
        />
        <Switch
          label="Sidewalks"
          checked={world.roads.sidewalks}
          onChange={(v) =>
            updateWorld({ roads: { sidewalks: v } }, v ? 'Add sidewalks' : 'Remove sidewalks')
          }
        />
      </Section>

      <Section title="Trees and grass" id="sec-vegetation" defaultOpen={false}>
        <Switch
          label="Grow plants"
          checked={world.vegetation.enabled}
          onChange={(v) =>
            updateWorld({ vegetation: { enabled: v } }, v ? 'Grow plants' : 'Clear plants')
          }
        />
        <SelectField<VegetationStyle>
          label="Kind"
          value={world.vegetation.style}
          options={optionsOf(VEGETATION_STYLES)}
          onChange={(v) =>
            updateWorld({ vegetation: { style: v } }, `Trees: ${VEGETATION_STYLES[v].label}`)
          }
        />
        <WorldSlider
          label="Tree density"
          value={world.vegetation.density}
          min={0}
          max={1}
          {...PERCENT}
          patch={(v) => ({ vegetation: { density: v } })}
        />
      </Section>

      <Section title="Light and weather" id="sec-lighting">
        <SelectField<LightingPreset>
          label="Time and sky"
          value={world.lighting.preset}
          options={optionsOf(LIGHTING_PRESETS)}
          onChange={(v) =>
            updateWorld({ lighting: { preset: v } }, `Light: ${LIGHTING_PRESETS[v].label}`)
          }
        />
        <WorldSlider
          label="Haze"
          value={world.lighting.fog}
          min={0}
          max={1}
          {...PERCENT}
          patch={(v) => ({ lighting: { fog: v } })}
        />
        <WorldSlider
          label="Exposure"
          value={world.lighting.exposure}
          min={0.4}
          max={1.8}
          unit="×"
          digits={2}
          patch={(v) => ({ lighting: { exposure: v } })}
        />
        <SelectField<ParticleMode>
          label="In the air"
          value={world.effects.particles}
          options={optionsOf(WEATHER)}
          onChange={(v) => updateWorld({ effects: { particles: v } }, `Weather: ${WEATHER[v]}`)}
        />
      </Section>

      <Section title="Materials" id="sec-materials" defaultOpen={false}>
        <SelectField<MaterialOverride>
          label="Walls and roofs"
          value={world.materials.override}
          options={[
            { value: 'none', label: 'As the style has them' },
            ...optionsOf(MATERIAL_OVERRIDES),
          ]}
          onChange={(v) =>
            updateWorld(
              { materials: { override: v } },
              `Materials: ${v === 'none' ? 'original' : MATERIAL_OVERRIDES[v].label}`,
            )
          }
        />
      </Section>

      <DisplaySection />
    </div>
  );
}

/** How the scene is drawn on this machine. None of it belongs to the project. */
function DisplaySection() {
  const quality = useUIStore((s) => s.quality);
  const autoQuality = useUIStore((s) => s.autoQuality);
  const showGrid = useUIStore((s) => s.showGrid);
  const showGizmo = useUIStore((s) => s.showGizmo);
  const showPerf = useUIStore((s) => s.showPerf);
  const traffic = useUIStore((s) => s.layers.traffic);
  const { set, toggleLayer } = useUIStore.getState();
  return (
    <Section title="Display" id="sec-display" defaultOpen={false}>
      <SelectField<QualityLevel>
        label="Quality"
        value={quality}
        options={optionsOf(QUALITY_LEVELS)}
        onChange={(v) => set({ quality: v })}
      />
      <Switch
        label="Lower it when frames get slow"
        checked={autoQuality}
        onChange={(v) => set({ autoQuality: v })}
      />
      <Switch label="Cars and people" checked={traffic} onChange={() => toggleLayer('traffic')} />
      <Switch label="Grid" checked={showGrid} onChange={(v) => set({ showGrid: v })} />
      <Switch label="Axis gizmo" checked={showGizmo} onChange={(v) => set({ showGizmo: v })} />
      <Switch label="Frame timings" checked={showPerf} onChange={(v) => set({ showPerf: v })} />
    </Section>
  );
}
