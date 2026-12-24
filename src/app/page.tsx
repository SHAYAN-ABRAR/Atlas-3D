'use client';

import { Moon, Sun } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useDropzone } from 'react-dropzone';
import { RecentProjects } from '@/components/landing/recent-projects';
import { StartForm, useStart } from '@/components/landing/start';
import { IconButton, buttonClass } from '@/components/ui/button';
import { Logo } from '@/components/ui/logo';
import { SceneBoundary } from '@/components/ui/scene-boundary';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useUIStore } from '@/stores/ui-store';

const Diorama = dynamic(() => import('@/components/landing/diorama'), { ssr: false });

/** What the studio reads and where it gets it, with the symbol each has on the map. */
const LEGEND: { symbol: ReactNode; name: string; text: string }[] = [
  {
    symbol: (
      <>
        <path d="M0 22 48 6" className="stroke-line-strong" strokeWidth="13" />
        <path d="M0 22 48 6" className="stroke-surface" strokeWidth="10" />
        <path d="M0 22 48 6" className="stroke-accent" strokeWidth="1.5" strokeDasharray="6 5" />
      </>
    ),
    name: 'Streets',
    text: 'OpenStreetMap’s own lines, with their lanes, one-way rules, bridges and flyovers. Traffic keeps to the side of the road that country drives on.',
  },
  {
    symbol: <path d="M8 5h20v7h12v12H8Z" className="fill-ink-faint" />,
    name: 'Buildings',
    text: 'Every mapped outline at its true size and place. Heights where somebody has recorded them, a careful guess where nobody has.',
  },
  {
    symbol: (
      <path
        d="M4 24c8-1 10-13 20-14s12 9 20 8M4 17c7-1 11-11 20-12s13 8 20 7M12 25c5-1 7-8 13-9s8 7 13 7"
        className="stroke-ink-faint"
        strokeWidth="1.3"
      />
    ),
    name: 'Ground',
    text: 'Measured elevation from Mapzen terrain tiles, or from Copernicus when they do not answer. If neither does, the ground is drawn flat and the studio says so.',
  },
  {
    symbol: (
      <>
        <path
          d="M0 15c8-6 16 5 24 0s16 5 24 0v15H0Z"
          className="fill-[#a7c5d4] dark:fill-[#3d6478]"
        />
        <circle cx="13" cy="7" r="4.5" className="fill-[#9db385] dark:fill-[#5b7552]" />
        <circle cx="23" cy="8" r="3.5" className="fill-[#9db385] dark:fill-[#5b7552]" />
      </>
    ),
    name: 'Water and parks',
    text: 'Shorelines, rivers, lakes and woods, and single trees where they are mapped.',
  },
  {
    symbol: (
      <>
        <path d="M10 4h28v22H10Z" className="fill-surface stroke-ink-faint" strokeWidth="1.3" />
        <path d="M14 21 22 11l6 6 4-4 4 5" className="stroke-ink-faint" strokeWidth="1.3" />
      </>
    ),
    name: 'A map of your own',
    text: 'Place names, coordinates or a drone’s GPS put an image on the globe. Sketches, plans and unlabelled maps are read by their colors instead.',
  },
];

const STUDIO: { name: string; text: string }[] = [
  {
    name: 'Look around',
    text: 'Orbit from above, walk the streets at eye height, fly, or take the tour. Mouse, keyboard and touch all work.',
  },
  {
    name: 'Change anything',
    text: 'Six architectural styles, seven skies, weather, trees, terrain and materials. Every change can be undone.',
  },
  {
    name: 'Say it instead',
    text: 'Type “sunset, and more trees”. A language model of your choice carries it out, and common requests work without one.',
  },
  {
    name: 'Take it with you',
    text: 'GLB and OBJ models, PNG pictures, or a project file that rebuilds the same world on another computer.',
  },
];

export default function LandingPage() {
  const theme = useUIStore((s) => s.theme);
  const { toggleTheme } = useUIStore.getState();
  const start = useStart();
  const still = useMediaQuery('(prefers-reduced-motion: reduce)');
  // The scene and stored theme exist only in the browser.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const { getRootProps, isDragActive } = useDropzone({
    noClick: true,
    noKeyboard: true,
    onDrop: (files) => files[0] && void start.openFile(files[0]),
  });

  return (
    <div
      {...getRootProps({
        className: 'min-h-screen bg-bg text-ink outline-none',
        role: undefined,
        tabIndex: -1,
      })}
    >
      <header className="flex h-14 items-center justify-between border-b border-line bg-surface px-5 sm:px-8">
        <span className="flex items-center gap-2.5">
          <Logo size={22} />
          <span className="text-base font-semibold">Atlas 3D</span>
        </span>
        <span className="flex items-center gap-2">
          {mounted && (
            <IconButton
              label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              onClick={toggleTheme}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </IconButton>
          )}
          <Link href="/studio" className={buttonClass('default')}>
            Open studio
          </Link>
        </span>
      </header>

      <main>
        <section className="relative border-b border-line lg:h-[calc(100vh-56px)] lg:max-h-[860px] lg:min-h-[600px]">
          <div className="relative h-[52vh] min-h-[320px] bg-raised lg:absolute lg:inset-0 lg:h-auto">
            {mounted && (
              <SceneBoundary>
                <Diorama theme={theme} still={still} />
              </SceneBoundary>
            )}
          </div>
          <div className="relative border-t border-line bg-surface px-5 py-8 sm:px-8 lg:absolute lg:bottom-8 lg:left-8 lg:w-[440px] lg:rounded-xl lg:border lg:border-line-strong lg:p-7">
            <h1 className="text-balance text-[2rem] font-bold leading-[1.1] tracking-[-0.015em] sm:text-[2.5rem]">
              Turn a map into a place you can walk through
            </h1>
            <p className="mb-6 mt-3 text-base text-ink-muted">
              Search for a real neighbourhood, or bring a map of your own. Atlas 3D raises its
              streets, buildings and hills to scale, and hands you the camera.
            </p>
            <StartForm start={start} />
            <p className="mt-4 text-xs text-ink-faint">
              Runs in your browser, without an account. Projects are kept on this device.
            </p>
          </div>
        </section>

        <RecentProjects />

        <section aria-labelledby="legend" className="border-b border-line">
          <div className="mx-auto grid w-full max-w-6xl gap-x-16 gap-y-8 px-5 py-14 sm:px-8 lg:grid-cols-[280px_1fr]">
            <div>
              <h2 id="legend" className="text-2xl font-bold tracking-[-0.01em]">
                What goes on the map
              </h2>
              <p className="mt-3 max-w-prose text-base text-ink-muted">
                One unit is one metre. A real place comes out the size it is, between 300 and 1,600
                metres across.
              </p>
            </div>
            <dl className="divide-y divide-line border-y border-line">
              {LEGEND.map(({ symbol, name, text }) => (
                <div
                  key={name}
                  className="grid grid-cols-[48px_1fr] gap-x-5 py-4 sm:grid-cols-[48px_150px_1fr]"
                >
                  <svg
                    width="48"
                    height="30"
                    viewBox="0 0 48 30"
                    fill="none"
                    aria-hidden
                    className="mt-0.5 overflow-hidden"
                  >
                    {symbol}
                  </svg>
                  <dt className="text-base font-semibold">{name}</dt>
                  <dd className="col-start-2 text-base text-ink-muted sm:col-start-3">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="studio" className="border-b border-line bg-surface">
          <div className="mx-auto w-full max-w-6xl px-5 py-14 sm:px-8">
            <h2 id="studio" className="text-2xl font-bold tracking-[-0.01em]">
              In the studio
            </h2>
            <dl className="mt-7 grid gap-x-12 gap-y-7 sm:grid-cols-2 lg:grid-cols-4">
              {STUDIO.map(({ name, text }) => (
                <div key={name}>
                  <dt className="text-base font-semibold">{name}</dt>
                  <dd className="mt-1.5 text-base text-ink-muted">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="privacy">
          <div className="mx-auto grid w-full max-w-6xl gap-x-16 gap-y-4 px-5 py-14 sm:px-8 lg:grid-cols-[280px_1fr]">
            <h2 id="privacy" className="text-2xl font-bold tracking-[-0.01em]">
              What leaves your device
            </h2>
            <div className="max-w-prose space-y-3 text-base text-ink-muted">
              <p>
                Your projects and map images stay here. Images are read by your browser, not by a
                server.
              </p>
              <p>
                To find a real place, the words you search for, or the place names printed on your
                map, go to OpenStreetMap’s search. The coordinates of the area you build go to the
                servers that hold its map and elevation data.
              </p>
              <p>
                Messages to the assistant go to the model you connect: Ollama on your own machine,
                or the one this site provides.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-5 py-6 text-xs text-ink-faint sm:px-8">
          <span className="mr-auto">Atlas 3D</span>
          <a
            className="hover:text-ink"
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
          >
            Map data © OpenStreetMap contributors
          </a>
          <a
            className="hover:text-ink"
            href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md"
            target="_blank"
            rel="noreferrer"
          >
            Terrain tiles by Mapzen
          </a>
          <a
            className="hover:text-ink"
            href="https://open-meteo.com/"
            target="_blank"
            rel="noreferrer"
          >
            Elevation by Open-Meteo
          </a>
        </div>
      </footer>

      {isDragActive && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-2 border-accent bg-black/50">
          <p className="rounded bg-surface px-5 py-3 text-base text-ink">
            Drop a map image or an .atlas3d project
          </p>
        </div>
      )}
    </div>
  );
}
