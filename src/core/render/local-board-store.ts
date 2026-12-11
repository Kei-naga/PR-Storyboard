import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type BoardKey,
  type BoardStore,
  parseRepoSlug,
  type SavedBoardPaths,
  validateBoardKey,
} from "../ports/index.js";
import { type Board, BoardSchema } from "../schemas/index.js";

export class LocalFileBoardStore implements BoardStore {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir ?? path.resolve(".storyboard");
  }

  private resolvePaths(key: BoardKey): { dir: string; boardPath: string; htmlPath: string } {
    validateBoardKey(key);
    const { owner, name } = parseRepoSlug(key.repo);
    // Normalize repo segments to lowercase so on-disk paths match InMemoryBoardStore
    // and GitHub's case-insensitive repository slugs even on case-sensitive filesystems.
    const dir = path.join(
      this.baseDir,
      owner.toLowerCase(),
      name.toLowerCase(),
      `${key.prNumber}-${key.sha}`,
    );
    return {
      dir,
      boardPath: path.join(dir, "board.json"),
      htmlPath: path.join(dir, "board.html"),
    };
  }

  async saveBoard(key: BoardKey, board: Board, html: string): Promise<SavedBoardPaths> {
    const validated = BoardSchema.parse(board);
    const { dir, boardPath, htmlPath } = this.resolvePaths(key);
    await mkdir(dir, { recursive: true });
    await Promise.all([
      writeFile(boardPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8"),
      writeFile(htmlPath, html, "utf8"),
    ]);
    return { boardPath, htmlPath };
  }

  async loadBoard(key: BoardKey): Promise<Board | null> {
    const { boardPath } = this.resolvePaths(key);
    try {
      const content = await readFile(boardPath, "utf8");
      return BoardSchema.parse(JSON.parse(content));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async loadBoardHtml(key: BoardKey): Promise<string | null> {
    const { htmlPath } = this.resolvePaths(key);
    try {
      return await readFile(htmlPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }
}
