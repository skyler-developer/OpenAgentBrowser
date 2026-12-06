// Forking a saved conversation's session file (ExecPlan 2026-12-06): a whole-file fork copies every
// entry via pi's forkFrom; a turn-indexed fork keeps only the branch prefix that ends that user
// turn, via pi's createBranchedSession. The source file is only ever read, never written.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SessionManager, type SessionMessageEntry } from "@earendil-works/pi-coding-agent";

/** Re-exported for callers and tests that build session fixtures next to the fork logic. */
export { SessionManager } from "@earendil-works/pi-coding-agent";

export interface ForkSessionInput {
  /** Session file of the conversation to fork; must already exist on disk. */
  sourceFile: string;
  /** Directory the forked session file is written to (created when missing). */
  sessionDir: string;
  /** Working directory recorded in the forked session's header. */
  cwd: string;
  /** 1-based user turn to keep, that turn's reply included; omit to fork the whole file. */
  turnIndex?: number;
}

/** User-message entries on the session's active branch, oldest first: one per recorded turn. */
function userTurns(branch: ReturnType<SessionManager["getBranch"]>): SessionMessageEntry[] {
  return branch.filter((entry): entry is SessionMessageEntry => entry.type === "message" && entry.message.role === "user");
}

/** Result of a fork: the new session file, plus the user-turn counts the shell cross-checks. */
export interface ForkSessionResult {
  sessionFile: string;
  /** User turns on the source's active branch. */
  sourceTurns: number;
  /** User turns kept on the fork: the whole source branch for a whole-file fork, `turnIndex` otherwise. */
  forkedTurns: number;
}

/**
 * Creates a forked session file and returns it with its turn counts. Whole-file forks carry every
 * entry (parentSession points back at the source); turn-indexed forks carry the root-to-turn-end
 * prefix of the active branch only. Throws when the source is missing or the turn index is out of
 * range; the caller reports the message as-is.
 */
export function forkSessionFile(input: ForkSessionInput): ForkSessionResult {
  if (!existsSync(input.sourceFile)) throw new Error("源会话文件已不存在，无法分叉。请刷新历史列表。");
  if (!statSync(input.sourceFile).isFile()) throw new Error("源会话路径不是文件，无法分叉。");
  mkdirSync(input.sessionDir, { recursive: true });
  if (input.turnIndex === undefined) {
    const source = SessionManager.open(input.sourceFile, input.sessionDir, input.cwd);
    const sourceTurns = userTurns(source.getBranch()).length;
    const forked = SessionManager.forkFrom(input.sourceFile, input.cwd, input.sessionDir).getSessionFile();
    if (!forked) throw new Error("分叉会话创建失败。");
    return { sessionFile: forked, sourceTurns, forkedTurns: sourceTurns };
  }
  // createBranchedSession re-points the manager it runs on to the new file, so it must never run on
  // a live conversation's manager: a throwaway manager reads the source file instead.
  const source = SessionManager.open(input.sourceFile, input.sessionDir, input.cwd);
  const branch = source.getBranch();
  const turns = userTurns(branch);
  const turn = turns[input.turnIndex - 1];
  if (!turn) throw new Error(`该会话只有 ${turns.length} 轮，无法从第 ${input.turnIndex} 轮分叉。`);
  const nextTurn = turns[input.turnIndex];
  // Keep everything up to the end of that turn: the entry before the next user message (the user
  // message itself when its reply never landed), or the branch end on the last turn.
  const leaf = nextTurn ? branch[branch.indexOf(nextTurn) - 1]! : branch[branch.length - 1]!;
  const forked = source.createBranchedSession(leaf.id);
  if (!forked || !existsSync(forked)) throw new Error("分叉会话创建失败。");
  return { sessionFile: forked, sourceTurns: turns.length, forkedTurns: input.turnIndex };
}

/** Session directory layout for a mode, under the shell's agent directory. */
export function sessionDirFor(agentDir: string, mode: "chat" | "local"): string {
  return join(agentDir, "sessions", mode);
}
