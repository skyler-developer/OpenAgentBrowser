// Task history on disk: one directory per task under userData/tasks/<id>/, holding task.json (meta) and
// task.jsonl (every agent event of that task, one JSON object per line). The history is pruned to a
// fixed number of tasks, oldest first.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentEvent, AgentMode } from "@oab/agent-core";

export type TaskOutcome = "done" | "cancelled" | "failed";

export interface TaskMeta {
  id: string;
  startedAt: string;
  text: string;
  mode: AgentMode;
  outcome?: TaskOutcome;
  endedAt?: string;
  /** Conversation file the task ran in; lets the user continue the conversation later. */
  sessionFile?: string;
}

export interface TaskDetail extends TaskMeta {
  events: AgentEvent[];
}

/** New tasks are kept, oldest removed beyond this count. */
export const MAX_TASKS = 500;

export class TaskStore {
  constructor(private readonly userData: string) {}

  private dir(id: string): string {
    return join(this.userData, "tasks", id);
  }

  begin(input: { text: string; mode: AgentMode }): TaskMeta {
    const startedAt = new Date();
    const id = `${startedAt.toISOString().replace(/[:.]/g, "-")}-${process.pid.toString(36)}`;
    const meta: TaskMeta = { id, startedAt: startedAt.toISOString(), text: input.text, mode: input.mode };
    mkdirSync(this.dir(id), { recursive: true });
    writeFileSync(join(this.dir(id), "task.json"), JSON.stringify(meta));
    return meta;
  }

  append(id: string, event: AgentEvent): void {
    const dir = this.dir(id);
    if (!existsSync(dir)) return;
    appendFileSync(join(dir, "task.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }

  /** Records which conversation file the task ran in, so it can be continued later. */
  attachSession(id: string, sessionFile: string): void {
    const file = join(this.dir(id), "task.json");
    if (!existsSync(file)) return;
    const meta = JSON.parse(readFileSync(file, "utf8")) as TaskMeta;
    writeFileSync(file, JSON.stringify({ ...meta, sessionFile } satisfies TaskMeta));
  }

  finish(id: string, outcome: TaskOutcome, extra: { sessionFile?: string } = {}): void {
    const file = join(this.dir(id), "task.json");
    if (!existsSync(file)) return;
    const meta = JSON.parse(readFileSync(file, "utf8")) as TaskMeta;
    writeFileSync(file, JSON.stringify({ ...meta, ...extra, outcome, endedAt: new Date().toISOString() } satisfies TaskMeta));
    this.prune();
  }

  list(): TaskMeta[] {
    const root = join(this.userData, "tasks");
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .filter((name) => existsSync(join(root, name, "task.json")))
      .map((name) => JSON.parse(readFileSync(join(root, name, "task.json"), "utf8")) as TaskMeta)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  read(id: string): TaskDetail | null {
    const dir = this.dir(id);
    const metaFile = join(dir, "task.json");
    if (!existsSync(metaFile)) return null;
    const meta = JSON.parse(readFileSync(metaFile, "utf8")) as TaskMeta;
    const log = join(dir, "task.jsonl");
    const events = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => (JSON.parse(line) as { at: string } & AgentEvent))
      : [];
    return { ...meta, events };
  }

  prune(): void {
    const tasks = this.list();
    for (const meta of tasks.slice(MAX_TASKS)) rmSync(this.dir(meta.id), { recursive: true, force: true });
  }
}
