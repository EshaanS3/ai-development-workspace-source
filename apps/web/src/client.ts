import type { Project, SourceFile } from '../../server/src/domain';

export interface Session { mode: 'local' | 'demo'; provider: 'model' | 'deterministic'; execution: 'docker' | 'simulated' }
export interface Recipe { id: string; title: string; instruction: string; path: string }
export interface Files { project: Project; files: SourceFile[]; recipe: Recipe }
export interface Metrics { workers: number; queued: number; running: number; completed: number; retries: number; average_ms: number | null }

export async function api<T>(url: string, options?: { method: 'POST' | 'PUT'; body?: unknown }): Promise<T> {
  const response = await fetch(`/api${url}`, options && {
    method: options.method,
    ...(options.body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'The workspace request failed.');
  return data as T;
}
