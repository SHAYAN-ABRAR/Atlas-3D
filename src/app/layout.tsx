import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';

// Overpass descends from the lettering on highway signs. The files come from
// npm, so builds need no font server. Its built-in metrics sit text high in
// its line; the overrides centre capitals in buttons and rows. The font loader
// reads these calls without running them, so every value is written out.
const sans = localFont({
  src: '../../node_modules/@fontsource-variable/overpass/files/overpass-latin-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-sans',
  declarations: [
    { prop: 'ascent-override', value: '95%' },
    { prop: 'descent-override', value: '25%' },
    { prop: 'line-gap-override', value: '0%' },
  ],
});
// Accented letters in place names; fetched only when a page shows one.
const sansExtended = localFont({
  src: '../../node_modules/@fontsource-variable/overpass/files/overpass-latin-ext-wght-normal.woff2',
  weight: '100 900',
  variable: '--font-sans-extended',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    { prop: 'ascent-override', value: '95%' },
    { prop: 'descent-override', value: '25%' },
    { prop: 'line-gap-override', value: '0%' },
    {
      prop: 'unicode-range',
      value:
        'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1E00-1E9F, U+1EF2-1EFF, U+20A0-20AB, U+20AD-20C0, U+2C60-2C7F, U+A720-A7FF',
    },
  ],
});
const mono = localFont({
  src: '../../node_modules/@fontsource-variable/overpass-mono/files/overpass-mono-latin-wght-normal.woff2',
  weight: '300 700',
  variable: '--font-mono',
  declarations: [
    { prop: 'ascent-override', value: '95%' },
    { prop: 'descent-override', value: '25%' },
    { prop: 'line-gap-override', value: '0%' },
  ],
});

export const metadata: Metadata = {
  title: 'Atlas 3D: turn any map into a place you can walk through',
  description:
    'Search for a real neighbourhood or bring a map of your own, and explore it in 3D: streets, buildings and hills to scale, in your browser.',
  applicationName: 'Atlas 3D',
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#1c2025' },
    { media: '(prefers-color-scheme: light)', color: '#fbfcfc' },
  ],
};

/** Applies the persisted theme before first paint — no flash. */
const themeBoot = `(function(){try{var s=localStorage.getItem('atlas3d:ui');var t=s?JSON.parse(s).state.theme:'dark';document.documentElement.classList.toggle('dark',t!=='light');}catch(e){document.documentElement.classList.add('dark');}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className="dark">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
      </head>
      <body className={`${sans.variable} ${sansExtended.variable} ${mono.variable} font-sans antialiased`}>
        {children}
      </body>
    </html>
  );
}
