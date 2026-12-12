// Project registry behavior: canonical-directory validation, stable ids, recency, persistence,
// bounded history, serialized mutations and the reveal-root boundary. Run with: pnpm test

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { ProjectStore, MAX_PROJECTS, isRevealPathAllowed } = await import("../apps/desktop/src/main/project-store.ts");

function directories() {
  const root = mkdtempSync(join(tmpdir(), "pibrowser-projects-test-"));
  const userData = join(root, "user-data");
  const a = join(root, "alpha");
  const b = join(root, "beta");
  mkdirSync(a);
  mkdirSync(b);
  return { root, userData, a, b };
}

test("opening a directory selects it, persists it and reuses its id on reopen", async () => {
  const { userData, a, b } = directories();
  const store = new ProjectStore(userData);
  assert.deepEqual(store.view(), { selectedProjectId: null, projects: [] });

  const first = await store.open(a);
  assert.equal(first.selectedProjectId, first.projects[0].id);
  assert.equal(first.projects[0].name, "alpha");
  assert.equal(first.projects[0].path, realpathSync(a));

  await store.open(b);
  const reopened = await store.open(a);
  assert.equal(reopened.projects.length, 2);
  assert.equal(reopened.projects[0].id, first.projects[0].id);
  assert.equal(reopened.projects[0].name, "alpha");
  assert.equal(reopened.selectedProjectId, first.projects[0].id);

  const restored = new ProjectStore(userData);
  assert.deepEqual(restored.view(), reopened);
});

test("resolve validates a prompt id without changing the default or recent order", async () => {
  const { userData, a, b } = directories();
  const store = new ProjectStore(userData);
  const alpha = (await store.open(a)).projects[0];
  const before = await store.open(b);
  const resolved = await store.resolve(alpha.id);
  assert.equal(resolved.path, realpathSync(a));
  assert.deepEqual(store.view(), before);
  await assert.rejects(() => store.resolve("missing"), /项目已不在列表中/u);
});

test("selecting no project persists the fallback and invalid directories fail loudly", async () => {
  const { root, userData, a } = directories();
  const store = new ProjectStore(userData);
  await store.open(a);
  const cleared = await store.select(null);
  assert.equal(cleared.selectedProjectId, null);
  assert.equal(cleared.projects.length, 1, "clearing the default does not delete recent projects");
  assert.equal(new ProjectStore(userData).view().selectedProjectId, null);
  await assert.rejects(() => store.open(join(root, "missing")), /项目目录不存在或不可用/u);
  const file = join(root, "plain.txt");
  writeFileSync(file, "not a directory");
  await assert.rejects(() => store.open(file), /项目目录不存在或不可用/u);
});

test("mutations are serialized and recents are bounded", async () => {
  const { root, userData, a, b } = directories();
  const store = new ProjectStore(userData);
  const [alphaOpened] = await Promise.all([store.open(a), store.open(b)]);
  const alpha = alphaOpened.projects[0];
  assert.equal(store.view().projects[0].name, "beta", "the later request wins regardless of realpath timing");

  for (let index = 0; index <= MAX_PROJECTS; index += 1) {
    const directory = join(root, `project-${index}`);
    mkdirSync(directory);
    await store.open(directory);
  }
  const view = store.view();
  assert.equal(view.projects.length, MAX_PROJECTS);
  assert.equal(view.projects[0].name, `project-${MAX_PROJECTS}`);
  assert.equal(view.selectedProjectId, view.projects[0].id);
  await assert.rejects(() => store.resolve(alpha.id), /项目已不在列表中/u);
  const restored = await store.restore({ id: alpha.id, name: alpha.name, path: alpha.path });
  assert.equal(restored.id, alpha.id);
  assert.equal((await store.resolve(alpha.id)).path, realpathSync(a));
  assert.equal(store.view().selectedProjectId, view.selectedProjectId, "history restoration does not change the default project");
});

test("reveal accepts only the delivery root or registered project directories", () => {
  const { root, a, b } = directories();
  const delivery = join(root, "delivery");
  mkdirSync(delivery);
  const roots = [delivery, a];
  assert.equal(isRevealPathAllowed(join(delivery, "report.md"), roots), true);
  assert.equal(isRevealPathAllowed(join(a, "nested", "table.xlsx"), roots), true);
  assert.equal(isRevealPathAllowed(join(a, "..inside-name"), roots), true, "an inside name may begin with dots");
  assert.equal(isRevealPathAllowed(join(b, "secret.txt"), roots), false);
  assert.equal(isRevealPathAllowed(`${a}-sibling/file.txt`, roots), false);
  assert.equal(isRevealPathAllowed(join(a, "..", "beta", "secret.txt"), roots), false);
});
