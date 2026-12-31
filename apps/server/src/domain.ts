export const templates = ['typescript', 'javascript', 'python'] as const;
export type Template = typeof templates[number];
export const states = ['QUEUED','RUNNING','PROPOSAL_READY','AWAITING_APPROVAL','TESTING','COMPLETED','FAILED','CANCELLED','REJECTED'] as const;
export type State = typeof states[number];
export const terminal: State[] = ['COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED'];
export interface SourceFile { path: string; content: string }
export interface Change { path: string; before: string; after: string; patch: string }
export interface Proposal { summary: string; changes: Change[] }
export interface Result { mode: 'simulated' | 'docker'; passed: boolean; duration: number; detail: string; output?: string }
export interface Project { id: string; name: string; template: Template; revision: number }
export interface Task {
  id: string;
  project_id: string;
  instruction: string;
  state: State;
  recipe: string | null;
  summary: string | null;
  proposal: Change[] | null;
  result: Result | null;
  iteration: number;
  retries: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}
export interface Trace { id: string; kind: string; message: string; created_at: string }
export interface JobTiming {
  id: string;
  kind: 'propose' | 'test';
  status: 'pending' | 'running' | 'done' | 'dead' | 'cancelled';
  attempt: number;
  available_at: string;
  started_at: string | null;
  finished_at: string | null;
}
export interface Job {
  id: string;
  task_id: string;
  kind: 'propose' | 'test';
  attempt: number;
  claim_token: string;
}

export class DomainError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
