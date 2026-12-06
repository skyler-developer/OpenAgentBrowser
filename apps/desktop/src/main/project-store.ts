// Local project registry. Main owns canonical paths; the renderer only sees records and sends ids back.
// A project is a stable id pointing at a real directory, not a user-editable filesystem path.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectEntry, ProjectRef, ProjectsView } from "../shared/ipc";

export const MAX_PROJECTS = 24;

interface ProjectsFile {
  selectedProjectId?: unknown;
  projects?: unknown;
}

function validProject(value: unknown): value is ProjectEntry {
  if (!value || typeof value !== "object") return false;
  const project = value as Record<string, unknown>;
  return typeof project.id === "string" && project.id.length > 0 && project.id.length <= 64 &&
    typeof project.name === "string" && project.name.length > 0 && project.name.length <= 256 &&
    typeof project.path === "string" && project.path.length > 0 && project.path.length <= 4096 &&
    typeof project.lastOpenedAt === "string" && project.lastOpenedAt.length > 0;
}

async function canonicalDirectory(path: string): Promise<string> {
  try {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory()) throw new Error("not a directory");
    return canonical;
  } catch {
    throw new Error("项目目录不存在或不可用，请重新选择。");
  }
}

function ref(project: ProjectEntry): ProjectRef {
  return { id: project.id, name: project.name, path: project.path };
}

/** Allows reveal only inside the configured delivery root or a registered project root. */
export function isRevealPathAllowed(target: string, roots: readonly string[]): boolean {
  const resolvedTarget = resolve(target);
  return roots.some((root) => {
    const rel = relative(resolve(root), resolvedTarget);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  });
}

export class ProjectStore {
  private projects: ProjectEntry[] = [];
  private selectedProjectId: string | null = null;
  private mutation: Promise<void> = Promise.resolve();
  private readonly userData: string;

  constructor(userData: string) {
    this.userData = userData;
    this.load();
  }

  private get file(): string {
    return join(this.userData, "projects.json");
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    const parsed = JSON.parse(readFileSync(this.file, "utf8")) as ProjectsFile;
    const seenIds = new Set<string>();
    const seenPaths = new Set<string>();
    this.projects = (Array.isArray(parsed.projects) ? parsed.projects : [])
      .filter(validProject)
      .filter((project) => {
        if (seenIds.has(project.id) || seenPaths.has(project.path)) return false;
        seenIds.add(project.id);
        seenPaths.add(project.path);
        return true;
      })
      .slice(0, MAX_PROJECTS);
    this.selectedProjectId = typeof parsed.selectedProjectId === "string" && this.projects.some((project) => project.id === parsed.selectedProjectId)
      ? parsed.selectedProjectId
      : null;
  }

  private save(): void {
    mkdirSync(this.userData, { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify({ selectedProjectId: this.selectedProjectId, projects: this.projects } satisfies ProjectsFile, null, 2));
    renameSync(temporary, this.file);
  }

  view(): ProjectsView {
    return {
      selectedProjectId: this.selectedProjectId,
      projects: this.projects.map((project) => ({ ...project })),
    };
  }

  /** Canonical directories allowed by the file-reveal IPC. */
  directories(): string[] {
    return this.projects.map((project) => project.path);
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutation.then(operation, operation);
    this.mutation = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Registers and selects a native-picker result. Reopening the same realpath preserves its id. */
  open(path: string): Promise<ProjectsView> {
    return this.serialize(async () => {
      const canonical = await canonicalDirectory(path);
      const now = new Date().toISOString();
      const existing = this.projects.find((project) => project.path === canonical);
      const project: ProjectEntry = existing
        ? { ...existing, name: basename(canonical) || canonical, lastOpenedAt: now }
        : { id: randomUUID(), name: basename(canonical) || canonical, path: canonical, lastOpenedAt: now };
      this.projects = [project, ...this.projects.filter((entry) => entry.id !== project.id)].slice(0, MAX_PROJECTS);
      this.selectedProjectId = project.id;
      this.save();
      return this.view();
    });
  }

  /** Selects a recent project without changing any existing conversation. */
  select(id: string | null): Promise<ProjectsView> {
    return this.serialize(async () => {
      if (id === null) {
        this.selectedProjectId = null;
        this.save();
        return this.view();
      }
      const existing = this.projects.find((project) => project.id === id);
      if (!existing) throw new Error("项目已不在列表中，请重新选择。");
      const canonical = await canonicalDirectory(existing.path);
      const project = { ...existing, path: canonical, name: basename(canonical) || canonical, lastOpenedAt: new Date().toISOString() };
      this.projects = [project, ...this.projects.filter((entry) => entry.id !== id)];
      this.selectedProjectId = id;
      this.save();
      return this.view();
    });
  }

  /** Restores a project referenced by retained task history after it fell out of the recent list. */
  restore(project: ProjectRef): Promise<ProjectRef> {
    return this.serialize(async () => {
      const canonical = await canonicalDirectory(project.path);
      const existing = this.projects.find((entry) => entry.id === project.id);
      const entry: ProjectEntry = {
        id: project.id,
        name: existing?.name ?? project.name,
        path: canonical,
        lastOpenedAt: new Date().toISOString(),
      };
      this.projects = [entry, ...this.projects.filter((candidate) => candidate.id !== entry.id)].slice(0, MAX_PROJECTS);
      this.save();
      return ref(entry);
    });
  }

  /** Resolves an untrusted renderer id at prompt time without changing the default or recent order. */
  async resolve(id: string | null): Promise<ProjectRef | null> {
    if (id === null) return null;
    const project = this.projects.find((entry) => entry.id === id);
    if (!project) throw new Error("项目已不在列表中，请重新选择。");
    const canonical = await canonicalDirectory(project.path);
    return { id: project.id, name: project.name, path: canonical };
  }
}
