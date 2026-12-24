# Atlas 3D

**Turn any map into a place you can walk through.**

<p align="center">
  <a href="https://atlas-3-d.vercel.app/intro.mp4">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/intro.webp" />
      <source type="image/avif" srcset="docs/media/intro.avif" />
      <img src="docs/media/intro.webp" width="860" alt="A 31-second film: a search for Lower Manhattan becomes a street map, the map rises into a 3D city, the studio turns it from day to night, and the camera flies into a medieval town and walks down its street" />
    </picture>
  </a>
  <br/>
  <sub>Every place in this film is drawn by the app's own renderer.</sub>
</p>

<div align="center">
<details>
  <summary><b>Watch it with sound</b></summary>
  <br/>
  <video src="https://github.com/user-attachments/assets/6d5cfd54-1966-40c5-af5c-95f8585edf30" controls width="860"></video>
  <sub>Press play, then click the speaker. GitHub starts every video muted.</sub>
</details>
</div>

Atlas 3D is a studio that runs in your browser. Search for a real neighbourhood and it
raises the streets, buildings and hills to scale from open map data. Or bring a map of your
own, such as a satellite image, floor plan or sketch, and it builds a world around that.
Or let it invent one. Then you get the camera, every setting, and an assistant that edits
the world when you ask it to.

There are no accounts and no database: projects live in IndexedDB and localStorage on your
computer.

Built with Next.js, React Three Fiber and Three.js. The assistant runs through
[Ollama](https://ollama.com), with a built-in offline interpreter as fallback, so the app is
fully usable without any model at all.

<p align="center">
  <img src="docs/media/studio.webp" width="860" alt="The studio: a generated city in the centre, layers on the left, design controls on the right" />
  <br/>
  <sub>The studio with a generated city. Try the <a href="https://atlas-3-d.vercel.app/">live demo</a>.</sub>
</p>

<p align="center">
  <img src="docs/media/landing.webp" width="860" alt="The front page: one town, drawn as a flat map on the left of a divider and built in 3D on the right" />
  <br/>
  <sub>The front page. Dragging the divider turns the same town from map to world.</sub>
</p>

---

## Table of contents

- [Quick start](#quick-start)
- [Building a real place](#building-a-real-place)
- [Before you deploy: map service rules](#before-you-deploy-map-service-rules)
- [Importing maps](#importing-maps)
- [Setting up the AI assistant](#setting-up-the-ai-assistant)
- [Using the studio](#using-the-studio)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [The procedural engine](#the-procedural-engine)
- [Exporting and sharing](#exporting-and-sharing)
- [Where your data lives](#where-your-data-lives)
- [Architecture](#architecture)
- [Performance](#performance)
- [Troubleshooting](#troubleshooting)
- [Scripts](#scripts)
- [Data and credits](#data-and-credits)

---

## Quick start

**Requirements:** Node.js 18.17+ and a browser with WebGL 2 (any recent Chrome, Edge,
Firefox or Safari).

```bash
git clone git@github.com:SHAYAN-ABRAR/atlas-3d.git
cd atlas-3d
npm install
npm run dev
```

Open <http://localhost:3000>. Search for a place, open a map image, or click
**Invent a world**, and you're in the studio. Real places, and reading the place names on a
map image, need an internet connection. The rest works offline.

For a production build:

```bash
npm run build
npm run start
```

---

## Building a real place

Press `L` in the studio, or use the search field on the front page.

1. **Find it.** Type a place or address and press Enter, or paste coordinates (decimal or
   degrees-minutes-seconds), a `geo:` address, or a link from Google Maps, Apple Maps, Bing
   or OpenStreetMap.
2. **Frame it.** Drag the small map until the square covers what you want, and set its
   width between 300 and 1,600 metres.
3. **Build it.** One unit in the scene is one metre.

What comes from where:

| Part | Source | How it is used |
|---|---|---|
| Position, name, address | [Nominatim](https://nominatim.org/) | Turns the search into latitude, longitude and an address. |
| Streets | OpenStreetMap, through [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) | Real centrelines with lane counts, one-way rules, bridges and flyovers. Traffic keeps to the side that country drives on. |
| Buildings | OpenStreetMap | Real outlines, courtyards included. Mapped heights and floor counts are used as they are; missing heights are estimated. |
| Water, parks, woods, trees | OpenStreetMap | Lakes with islands, rivers, coastlines, green areas, and single trees where they are mapped. |
| Ground | [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), then [Open-Meteo](https://open-meteo.com/) | Measured elevation, with rooftop noise smoothed out. |

The **Place** panel lists the centre, the bounding box, how the place was found, and how
many buildings have a mapped height. The status bar shows the coordinates under the pointer.

**When a service fails.** Overpass has four public servers, and the next one is tried when
one is busy. If the terrain tiles do not answer, Open-Meteo is asked; if that fails too, the
ground is drawn flat and the studio says so. If no map data arrives, the current world stays
as it is and you can try again.

Up to 6,000 buildings and 4,000 mapped trees are loaded per place.

---

## Before you deploy: map service rules

The app uses free public services by default. They are run for everyone, and each has rules
that apply to **your whole site**, not to one visitor.

- **Nominatim** (place search). Read the
  [usage policy](https://operations.osmfoundation.org/policies/nominatim/) before you
  publish the app. The limit is **one request per second for all your visitors together**.
  Search-as-you-type is forbidden, results must be cached, and OpenStreetMap must be
  credited. The app searches only when a search is submitted, spaces its requests more than
  a second apart, and remembers the last 60 results. It can only do that inside one browser,
  so a busy site needs its own server or a commercial provider.
- **OpenStreetMap tiles** (the small map in the place dialog). See the
  [tile policy](https://operations.osmfoundation.org/policies/tiles/). Only tiles in view
  are loaded, and nothing is downloaded in bulk.
- **Overpass** (streets and buildings). The public servers are shared. One place is one
  request, repeated on another server only when the first is busy.
- **Open-Meteo** (fallback elevation). Its free service is for non-commercial use.

Two variables point the app at other servers. They are read at build time, so rebuild after
changing them:

| Variable | Meaning |
|---|---|
| `NEXT_PUBLIC_GEOCODER_URL` | Address of another Nominatim server, or `off` to switch place search off. Coordinates and map links still work without it. |
| `NEXT_PUBLIC_OVERPASS_URL` | The interpreter address of another Overpass server, used instead of the public ones. |

---

## Importing maps

Drop an image on the front page or on the scene, or add it in the **Place** panel. PNG, JPG
and WEBP up to 40 MB work.

**1. Finding where it is.** The importer looks for a position in this order:

1. coordinates in the file name;
2. the GPS position of a drone photo (other cameras are ignored, because a photo of a paper
   map records where the photo was taken);
3. coordinates printed on the map;
4. place names printed on the map. They are read on your machine with tesseract.js, looked
   up, and fitted against their positions in the image. That gives the map's centre *and*
   its scale, and names that match the wrong town are dropped.

When one of these works, the real place is built as described above.

**2. Reading the colors (everything else, and the offline fallback).** The image is
downsampled to a 96×96 grid in a Web Worker, auto-leveled so hazy and punchy renders measure
alike, and each cell is classified:

| Class | Detected from | Effect on generation |
|---|---|---|
| Water | blue or algae-green, glassy-smooth regions | sinks below the water line |
| Vegetation | green-dominant or textured dark canopy | forests concentrate here |
| Road | ribbon-shaped gray/dark corridors, route overlays | road segments trace the runs |
| Building | massive bright or textured blocks, brick/roof reds | lots and structures appear here |
| Terrain | warm dirt, sand, open ground, everything else | normal heightfield |

Ambiguous colors (gray pavement vs. rooftop, dark pond vs. tree shade) are resolved by
*shape*: thin ribbons become streets, compact smooth blobs become water, textured mass
becomes buildings or canopy.

The map is stored with the project, so you can read it again, replace it, remove it, or
switch **Follow this map** off at any time. This works with floor plans, blueprints,
historical and fantasy maps, and pen-on-paper sketches: anything where color roughly encodes
meaning.

---

## Setting up the AI assistant

The **Assistant** tab is a co-designer with hands on every control the design panel
exposes. Its replies carry validated scene commands that edit the live world:

- **Direct the world in plain language.** "Create a medieval kingdom", "make it
  mountainous with rivers", "cyberpunk night with rain": world generation, terrain,
  architecture, roads, vegetation, water, lighting, weather and materials are all fair
  game, including precise tweaks like "make all roads 25% wider".
- **Ask grounded questions.** The model sees a compact live summary of the scene
  (building counts, road length, coverage, seed, performance, and the real place if there
  is one), so "how many buildings are there?" gets a real answer.
- **Drive the camera.** Ask for a fly-through and it tours the world; touching any input
  hands the camera straight back to you.
- **One request, one undo step.** A reply carrying several commands applies at once, and
  a single `Ctrl Z` reverts the whole request.
- **See its work.** Replies stream in live, every applied command is listed in green under
  the message, and anything handled by the offline interpreter is marked *Understood
  without a model*. Earlier requests, saved ones, and 19 examples are in the same panel.

The assistant streams from a locally running Ollama server, or, on a deployed site with
a hosted assistant configured (see below), from a server-side proxy, so visitors don't
need Ollama at all. Locally, messages stay on your machine unless you choose an Ollama
**cloud** model (those execute on Ollama's servers under your Ollama account).

```bash
# install ollama from https://ollama.com, then:
ollama run gemma4:31b-cloud
```

The default model is `gemma4:31b-cloud`. Both the endpoint (`http://127.0.0.1:11434`) and
the model name are configurable in **Settings → Assistant**, with a one-click connection
test. Any chat-capable Ollama model works, e.g. `glm-5.1:cloud` or a fully local model
like `llama3.1`.

> **Note on cloud models:** `-cloud` tags execute on Ollama's servers under your Ollama
> account, and some require a paid Ollama subscription. If the assistant says *Model
> not installed* or requests fail with `403 — this model requires a subscription`, either
> upgrade at [ollama.com/upgrade](https://ollama.com/upgrade) or switch the model in
> Settings.

### Deploying for visitors (hosted assistant)

On a deployed site (Vercel, etc.) visitors don't run Ollama, so the app ships a
server-side proxy at `/api/assistant`. Set these environment variables on the
deployment and every visitor gets a working assistant; the API key never reaches
the browser:

| Variable | Required | Meaning |
| --- | --- | --- |
| `ASSISTANT_API_KEY` | yes | Enables the proxy. API key for the upstream host (for ollama.com: **Settings → API Keys**). |
| `ASSISTANT_UPSTREAM_URL` | no | Ollama-compatible server to forward to. Defaults to `https://ollama.com` (Ollama cloud). |
| `ASSISTANT_MODEL` | no | Force a model server-side, overriding whatever clients have configured. |

The client probes the proxy first and falls back to local Ollama, so `npm run dev`
without a key uses your own Ollama. Users who set a custom endpoint in
**Settings → Assistant** always win over both defaults.

### No Ollama? It still works

When the model is unreachable, a built-in offline interpreter maps common requests to
scene commands using keyword rules. All of these work with zero AI setup:

- “Create a medieval kingdom” · “Generate a cyberpunk district”
- “Sunset lighting” · “Rainy evening” · “Clear night with stars”
- “Replace every building with Japanese architecture”
- “Make all roads 25% wider” · “Add sidewalks”
- “Make it mountainous with rivers” · “More trees” · “Make everything marble”
- “How many buildings are there?” · “Optimize this scene for mobile”
- “Give me a cinematic fly-through”

### How the AI edits the scene

The model receives a compact summary of the live world (terrain, city, lighting, stats)
and replies with a short sentence plus a fenced ` ```atlas ` block containing JSON
commands, for example:

```json
{ "commands": [ { "action": "set_lighting", "preset": "sunset" },
                { "action": "set_weather", "particles": "rain" } ] }
```

Atlas validates each command, applies the whole batch as **one undo step**, and strips the
JSON from the chat. The full action list covers world generation, terrain, buildings,
roads, vegetation, water, lighting, weather, materials, camera fly-throughs, optimization
and scene statistics.

---

## Using the studio

The scene fills the window, with panels on either side. Drag a panel's edge to resize it,
or double-click the edge to restore its size. On tablets the panels open over the scene, and
on phones they rise from the bottom.

### Left panels

| Panel | What it does |
|---|---|
| **Layers** | What the world is made of (ground, water, streets, buildings, cars and people, trees and grass, weather), how much of each there is, and a switch for each. Clicking a row opens its settings. |
| **Place** | The real place or map image behind the world: its position and facts, a switch to build without it, and tools to move, resize, read again, replace or remove it. |
| **Starter worlds** | Six complete worlds: Medieval Kingdom, Cyberpunk District, Modern City, Island Village, Mountain Wilds, Nordic Harbor. |
| **History** | The undo timeline. Every edit is a labeled entry; click any of them to go back to it. |

### Right panels

| Panel | What it does |
|---|---|
| **Design** | World (seed, new variation), Ground and water, Buildings, Streets, Trees and grass, Light and weather, Materials, and Display (quality, overlays). Values can be dragged or typed. A drag is one undo step. |
| **Assistant** | The chat described above. |

### Activity

`Ctrl J` opens a log of everything the app does, a live performance graph, and the figures
of the current world.

### The scene

- **Orbit** (`1`): drag to turn, scroll to zoom, right-drag to move. After a click on the
  scene, WASD moves too.
- **Walk** (`2`): click the scene to look around; WASD to walk, Shift to run, Space to
  jump, Esc to get the pointer back. Bridges can be crossed.
- **Fly** (`3`): the same, with E and Q (or Space and C) for up and down.
- **Touch:** one finger turns, two move, pinching zooms. Walking and flying use an
  on-screen stick.
- **Fly-through tour:** the clapperboard button, the command palette, or ask the
  assistant. Any input hands the camera back to you.
- **Overview map** (`M`): your position and field of view from above. **Click it to go
  there.**
- Compass, zoom buttons, scale bar, saved views (`Shift B`), show everything (`F`), grid
  (`G`), full screen (`Shift F`), and pictures of the view.

Autosave runs about 1.2 s after you stop editing, and `Ctrl S` saves at once. Dark and light
themes are in Settings and in the top bar.

---

## Keyboard shortcuts

Press `?` in the studio for this list in-app. On a Mac, use `⌘` for `Ctrl`.

| Keys | Action |
|---|---|
| `Ctrl K` | Find a place or a command |
| `L` | Build a real place |
| `Ctrl S` | Save project |
| `Ctrl Z` / `Ctrl ⇧ Z` / `Ctrl Y` | Undo / redo / redo |
| `Ctrl B` / `Ctrl I` / `Ctrl J` | Toggle left panel / right panel / activity |
| `1` / `2` / `3` | Orbit / walk / fly camera |
| `F` | Show everything |
| `G` / `M` / `P` | Toggle grid / overview map / frame timings |
| `⇧ B` | Save this view |
| `⇧ F` | Full screen |
| `?` | Shortcut list |

---

## The procedural engine

Everything derives deterministically from a small, serializable **world description**
(seed + settings, plus the map data of a real place). The same description produces the
identical world on any machine, which is what makes undo, autosave and project sharing
cheap.

- **Terrain:** seeded simplex/fBm heightfields in six styles: *flat, plains, rolling
  hills, mountains* (domain-warped ridged multifractal), *islands* (radial falloff), and
  *canyon* (terraced). Rivers walk downhill from high ground with momentum and carve smooth
  channels. The land carries on past the map's edge into the haze.
- **Towns:** three street layouts (*grid*, *radial*, *organic*) with terrain-aware lot
  placement, downtown height falloff, and terrain **grading**: the ground is smoothed under
  every road and flattened under every building. Medieval radial towns get a castle keep.
- **Streets:** asphalt with cracks, repairs and oil stains, lane markings, crosswalks, stop lines, curbs,
  sidewalks and street lamps, with rounded corners at every junction and bridges over water.
- **Traffic:** cars, vans and buses follow lanes through curved turns, keep their distance,
  brake for corners and give way at junctions. People walk on the sidewalks.
- **Architecture:** six styles (*modern, medieval, japanese, cyberpunk, nordic,
  industrial*), each with its own walls, windows, roofs and details: parapets, rooftop
  plant, water tanks, solar panels, balconies, mullions, chimneys, timber framing. Glass
  reflects the sky by day and windows light up after dark. New buildings rise with a
  cubic-bezier curve.
- **Plants:** trees grow from a branching structure with bark and leaf clusters, in several
  shapes per species and three levels of detail. Grass is instanced tufts. Wind moves both
  in gusts of drifting noise, and it is shorter beside streets.
- **Light:** seven presets (*midday, dawn, sunset, night, overcast, rainy evening,
  cyberpunk night*) set the sun, sky scattering, clouds, haze, stars, exposure, window
  glow and street lighting. Soft shadows follow the view, and reflections come from the same
  sky. Weather: rain, snow, fireflies, embers.
- **Materials:** scene-wide overrides (marble, dark walnut, concrete, sandstone,
  obsidian, copper) that re-skin every building; *As the style has them* restores them.

All textures and models are generated at runtime. There are no texture or model files in the
repository.

---

## Exporting and sharing

From the **Export** menu in the top bar:

| Format | Notes |
|---|---|
| **GLB** | Instancing is baked into plain meshes; opens in Blender, three.js viewers, game engines. |
| **OBJ** | Same baked geometry for legacy pipelines. |
| **PNG** | Exact viewport frame at canvas resolution. |
| **.atlas3d** | The whole project (world description, seed, map data, source image) as one JSON file. Drop it onto Atlas 3D on any other computer and the **identical** world is rebuilt there. |

Hidden layers, grass, traffic and overlays are left out of the models. A place built from
OpenStreetMap stays under its licence when you export it: credit
*© OpenStreetMap contributors*.

---

## Where your data lives

Projects are local. Refresh, close the tab, reboot, and nothing is lost.

| Store | Contents |
|---|---|
| IndexedDB `atlas3d` → `projects` | Full project records: world state, map data, source image, thumbnail, timestamps. |
| `localStorage atlas3d:ui` | Theme, panel layout and sizes, quality tier, saved views, Ollama endpoint/model. |
| `localStorage atlas3d:current-project` | Which project the studio reopens. |
| `localStorage atlas3d:geocode-cache` | The last 60 place searches, so they are not asked again. |
| `localStorage atlas3d:prompt-history` / `atlas3d:saved-prompts` | Assistant history and saved requests. |
| `localStorage atlas3d:chat:<project-id>` | Per-project conversation. |

What does leave your machine, and only when you use the feature:

- **Place search:** the words you search for, or the place names read from a map image, go
  to Nominatim. The image itself does not.
- **Real places:** the coordinates of the area go to Overpass, the terrain tile server and,
  as fallback, Open-Meteo. The place dialog loads map tiles from OpenStreetMap.
- **Reading labels:** the text recognition engine and its English data are downloaded from
  the jsDelivr CDN the first time.
- **Assistant:** messages go to the model you connect.

To wipe everything, clear the site data for the app in your browser.

---

## Architecture

```
src/
  app/               Next.js App Router: front page, /studio, assistant proxy, design tokens
  components/
    ui/              Hand-rolled primitives (button, select, slider, dialog, popover, tabs…)
    landing/         Map-to-world divider, start form, recent projects
    workspace/       Top bar, tool rail, panels, place dialog, assistant, palette, telemetry
  three/             R3F scene graph
    world-scene.tsx  A generated world with its light, weather and street life
    architecture.ts  Buildings: facades, roofs and details per style
    road-geometry.ts Pavement, markings, curbs, sidewalks, junctions, bridges
    foliage.ts       Branching trees; grass.tsx, vegetation.tsx place them
    traffic.tsx      Cars and people; the driving model is lib/traffic.ts
    shaders.ts       Wind, construction, lamp light and tone mapping
  lib/
    worldgen/        The pure generation pipeline (heightfield → town → grading → trees),
                     and place.ts for real terrain and footprints
    geo.ts           Coordinates, projections, fitting labels to positions
    noise.ts rng.ts  Seeded simplex/fBm/ridged noise, mulberry32 PRNG
    bus.ts           Typed event bus + per-frame runtime values (kept out of React state)
    minimap-draw.ts  Shared top-down renderer (overview map, thumbnails, front page)
  services/          Geocoding, OpenStreetMap, elevation, map import, text recognition,
                     IndexedDB, Ollama client + command protocol, exporters, share format
  stores/            Zustand: project (world + undo/redo + logs), UI layout, chat
  hooks/             Keyboard shortcuts, debounced autosave, the generated world
  workers/           Map-classification Web Worker (main-thread fallback included)
  config/            Design constants, presets, world/prompt templates, action registry
  types/             Strict shared TypeScript types
tests/               Unit and regression tests, run on the real modules
```

Design decisions worth knowing:

- **Description vs. derivation.** `WorldState` is the only persisted truth: a few KB of
  JSON, or more when it carries the map data of a real place. The heavy `GeneratedWorld`
  (heightfield, building/tree instances, stats) is a cached pure function of it, so cosmetic
  edits like lighting never trigger regeneration.
- **One surface for streets.** Pavement, curbs, markings, cars and people all read the same
  road profile, so they cannot drift apart.
- **One undo model.** Panel edits, AI command batches and slider drags all commit
  snapshots to the same history; the History panel is just a view of it.
- **Imperative escape hatch.** Camera moves, exports and screenshots flow through a tiny
  typed event bus instead of React state; per-frame values (FPS, camera pose) live in a
  mutable runtime object polled by the status bar and overview map.
- **Command palette and shortcuts share one action registry**, so they can never drift
  apart.

---

## Performance

- Buildings are merged by material, and trees, grass, cars, people and lamps are
  **instanced**. The default city takes about 80 to 115 draw calls and 0.8 to 1.3 million
  triangles on *Balanced*, shadow pass included.
- Three quality tiers (*Mobile, Balanced, Quality*) set the resolution, shadows, tree
  detail, grass and traffic. Phones start on *Mobile*.
- An **auto-governor** steps the quality down once and logs it when FPS stays below ~27 for
  five seconds.
- Shadows cover only what is in view, distant trees drop to simpler models, geometry and
  textures are disposed on regeneration, and generated worlds are cached.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| **Place search is busy** or could not be reached | The public search server allows one request per second for the whole site. Wait a few seconds, or paste coordinates. |
| **OpenStreetMap servers are busy** | All public Overpass servers were overloaded. Try again in a minute. |
| A place looks empty or its buildings are all alike | Coverage depends on what volunteers have mapped there. The Place panel shows how many buildings have a height. |
| Assistant says **Working offline** | Ollama isn't running. Start it (`ollama serve` happens automatically with the desktop app) and click the status to check again. Offline commands still work meanwhile. |
| Assistant says **Model not installed** | `ollama pull <model>`, or change the model in Settings to one you already have (`ollama list`). |
| `403 — model requires a subscription` in the log | That Ollama **cloud** model isn't included in your Ollama plan. Upgrade at ollama.com/upgrade or pick another model in Settings. |
| The 3D view could not start | Confirm WebGL 2 at `chrome://gpu` (or your browser's equivalent) and that hardware acceleration is enabled. |
| FPS is low | Let the auto-governor act, or set Display → Quality to *Mobile*; choose a smaller area or fewer trees for very large scenes. |

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Development server at `localhost:3000` |
| `npm run build` | Type-checked, linted production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm test` | Tests for real places, streets, traffic, persistence, exports, camera controls and adaptive quality |
| `npm run format` | Prettier over `src/` |

---

## Data and credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the
  Open Database License. Place search by [Nominatim](https://nominatim.org/).
- Terrain tiles by Mapzen, now Tilezen, hosted on AWS; see its
  [data sources](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).
- Fallback elevation from the Copernicus DEM, served by [Open-Meteo](https://open-meteo.com/).
- [Overpass and Overpass Mono](https://overpassfont.org/) typefaces, under the SIL Open Font
  License.

The app shows the first three on screen whenever a real place is open. Keep them there.

---

Built by **Shayan Abrar**. Powered by Next.js, React Three Fiber, Three.js, Zustand,
Tailwind CSS, tesseract.js and Ollama.
