'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { useDropzone } from 'react-dropzone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { arrival } from '@/lib/bus';
import { putProject, saveLocal } from '@/services/db';
import { isShareFile, readShareFile } from '@/services/share';
import { useProjectStore } from '@/stores/project-store';

/** The three ways in: a real place, a map of your own, an invented world. */
export function useStart() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  /** Opens the studio on a new project. */
  const begin = async () => {
    const store = useProjectStore.getState();
    const id = store.newProject();
    const record = store.toRecord(null);
    // Without storage the studio still opens; it just starts its own project.
    if (record) await putProject(record).catch(() => undefined);
    saveLocal('current-project', id);
    router.push('/studio');
  };

  const openFile = async (file: File) => {
    setError(null);
    if (isShareFile(file)) {
      try {
        const record = await readShareFile(file);
        await putProject(record);
        saveLocal('current-project', record.id);
        router.push('/studio');
      } catch {
        setError(`“${file.name}” is not a readable Atlas 3D project.`);
      }
      return;
    }
    if (!file.type.startsWith('image/')) {
      setError(`“${file.name}” is not an image. Use PNG, JPG or WEBP, or an .atlas3d project.`);
      return;
    }
    arrival.file = file;
    await begin();
  };

  const openPlace = async (query: string) => {
    arrival.place = query;
    await begin();
  };

  return { begin, openFile, openPlace, error };
}

export function StartForm({ start }: { start: ReturnType<typeof useStart> }) {
  const [query, setQuery] = useState('');
  const { getInputProps, open } = useDropzone({
    accept: { 'image/*': [], 'application/json': ['.atlas3d'] },
    multiple: false,
    noClick: true,
    noKeyboard: true,
    noDrag: true,
    onDrop: (accepted, rejected) => {
      const file = accepted[0] ?? rejected[0]?.file;
      if (file) void start.openFile(file);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void start.openPlace(query.trim());
  };

  return (
    <div>
      <form onSubmit={submit} role="search" className="flex gap-2">
        <Input
          type="search"
          aria-label="Place, address or coordinates"
          placeholder="Place, address or coordinates"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-11 px-3.5 text-base"
        />
        <Button type="submit" variant="primary" size="lg">
          Search
        </Button>
      </form>
      <input {...getInputProps({ 'aria-label': 'Map image or project file' })} />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button className="h-10" onClick={open}>
          Open a map image
        </Button>
        <Button className="h-10" onClick={() => void start.begin()}>
          Invent a world
        </Button>
      </div>
      {start.error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {start.error}
        </p>
      )}
    </div>
  );
}
