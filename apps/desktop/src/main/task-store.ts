// Task history on disk: one directory per task under userData/tasks/<id>/, holding task.json (meta) and
// task.jsonl (every agent event of that task, one JSON object per line). The history is pruned to a
// fixed number of tasks, oldest first.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentEvent, AgentMode, ConversationDetail, ConversationSummary, ProjectRef, TaskMeta, TaskOutcome } from "../shared/ipc";

/** New tasks are kept, oldest removed beyond this count. */
export const MAX_TASKS = 500;

export class TaskStore {
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
  }

  private dir(id: string): string {
    return join(this.userData, "tasks", id);
  }

  begin(input: { text: string; mode: AgentMode; providerId?: string; providerName?: string; modelId?: string; modelName?: string; projectId?: string; projectName?: string; projectPath?: string }): TaskMeta {
    const startedAt = new Date();
    const id = `${startedAt.toISOString().replace(/[:.]/g, "-")}-${process.pid.toString(36)}`;
    const meta: TaskMeta = {
      id,
      startedAt: startedAt.toISOString(),
      text: input.text,
      mode: input.mode,
      providerId: input.providerId,
      providerName: input.providerName,
      modelId: input.modelId,
      modelName: input.modelName,
      projectId: input.projectId,
      projectName: input.projectName,
      projectPath: input.projectPath,
    };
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

  /** Most recently active conversations first. Tasks without a session remain independent. */
  listConversations(): ConversationSummary[] {
    const conversations = new Map<string, ConversationSummary>();
    for (const task of this.list()) {
      const key = task.sessionFile ? `session:${task.sessionFile}` : `task:${task.id}`;
      const existing = conversations.get(key);
      if (existing) {
        // The oldest retained turn supplies the title and ID; the newest supplies status and ordering.
        existing.id = task.id;
        existing.title = task.text;
        existing.turnCount += 1;
      } else {
        conversations.set(key, {
          id: task.id,
          title: task.text,
          updatedAt: task.startedAt,
          turnCount: 1,
          mode: task.mode,
          latestOutcome: task.outcome,
          providerName: task.providerName,
          modelName: task.modelName,
          projectId: task.projectId,
          projectName: task.projectName,
          projectPath: task.projectPath,
        });
      }
    }
    return [...conversations.values()];
  }

  /** Returns the main-recorded project for a resumed session after its recent entry was evicted. */
  projectForSession(sessionFile: string, projectId: string): ProjectRef | null {
    const task = this.list().find((candidate) => candidate.sessionFile === sessionFile && candidate.projectId === projectId && candidate.projectName && candidate.projectPath);
    return task?.projectId && task.projectName && task.projectPath
      ? { id: task.projectId, name: task.projectName, path: task.projectPath }
      : null;
  }

  readConversation(id: string): ConversationDetail | null {
    const tasks = this.list();
    const selected = tasks.find((task) => task.id === id);
    if (!selected) return null;
    const sessionFile = selected.sessionFile || undefined;
    const turns = sessionFile ? tasks.filter((task) => task.sessionFile === sessionFile).reverse() : [selected];
    return { sessionFile, turns: turns.map((task) => ({ ...task, events: this.readEvents(task.id) })) };
  }

  private list(): TaskMeta[] {
    const root = join(this.userData, "tasks");
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .filter((name) => existsSync(join(root, name, "task.json")))
      .map((name) => JSON.parse(readFileSync(join(root, name, "task.json"), "utf8")) as TaskMeta)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  }

  private readEvents(id: string): AgentEvent[] {
    const log = join(this.dir(id), "task.jsonl");
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AgentEvent);
  }

  prune(): void {
    const tasks = this.list();
    for (const meta of tasks.slice(MAX_TASKS)) rmSync(this.dir(meta.id), { recursive: true, force: true });
  }
}
