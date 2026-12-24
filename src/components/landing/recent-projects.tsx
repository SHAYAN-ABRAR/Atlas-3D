'use client';

import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { timeAgo } from '@/lib/utils';
import { deleteProject, listProjects, loadLocal, removeLocal, saveLocal } from '@/services/db';
import type { ProjectRecord } from '@/types/project';

export function RecentProjects() {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  /** The project whose delete button has been pressed once. */
  const [doomed, setDoomed] = useState<string | null>(null);

  useEffect(() => {
    listProjects()
      .then(setProjects)
      .catch(() => setProjects([]));
  }, []);
  useEffect(() => {
    if (!doomed) return;
    const timer = setTimeout(() => setDoomed(null), 4000);
    return () => clearTimeout(timer);
  }, [doomed]);

  if (projects.length === 0) return null;

  const open = (id: string) => {
    saveLocal('current-project', id);
    router.push('/studio');
  };
  const remove = async (id: string) => {
    if (doomed !== id) {
      setDoomed(id);
      return;
    }
    await deleteProject(id);
    removeLocal(`chat:${id}`);
    if (loadLocal<string | null>('current-project', null) === id) removeLocal('current-project');
    setProjects((all) => all.filter((p) => p.id !== id));
  };

  return (
    <section aria-labelledby="projects" className="border-b border-line">
      <div className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8">
        <h2 id="projects" className="text-lg font-semibold">
          Your projects
        </h2>
        <ul className="mt-5 grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-3 lg:grid-cols-4">
          {projects.slice(0, 8).map((p) => (
            <li key={p.id} className="group relative">
              <button type="button" onClick={() => open(p.id)} className="block w-full text-left">
                <span className="block aspect-[16/10] overflow-hidden rounded border border-line-strong bg-raised group-hover:border-ink-faint">
                  {p.thumbnail && (
                    <img src={p.thumbnail} alt="" className="h-full w-full object-cover" />
                  )}
                </span>
                <span className="mt-2 block truncate pr-9 text-sm font-medium">{p.name}</span>
                <span className="block text-xs text-ink-faint">Changed {timeAgo(p.updatedAt)}</span>
              </button>
              <button
                type="button"
                onClick={() => void remove(p.id)}
                aria-label={doomed === p.id ? `Really delete ${p.name}` : `Delete ${p.name}`}
                className={
                  doomed === p.id
                    ? 'absolute bottom-0.5 right-0 rounded bg-danger px-2 py-1 text-xs font-semibold text-surface'
                    : 'absolute bottom-0.5 right-0 rounded p-1.5 text-ink-faint hover:bg-overlay hover:text-danger'
                }
              >
                {doomed === p.id ? 'Delete' : <Trash2 size={14} />}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
