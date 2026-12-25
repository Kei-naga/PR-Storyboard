import {
  type BoardKey,
  type BoardStore,
  type SavedBoardPaths,
  validateBoardKey,
} from "../../../src/core/ports/index.js";
import { type Board, BoardSchema } from "../../../src/core/schemas/index.js";

export class InMemoryBoardStore implements BoardStore {
  private readonly boards = new Map<string, { board: Board; html: string }>();

  private toKey(key: BoardKey): string {
    validateBoardKey(key);
    return `${key.repo.toLowerCase()}/${this.changeOf(key)}`;
  }

  private changeOf(key: BoardKey): string {
    return "prNumber" in key ? `${key.prNumber}-${key.sha}` : `${key.baseSha}..${key.sha}`;
  }

  async saveBoard(key: BoardKey, board: Board, html: string): Promise<SavedBoardPaths> {
    const mapKey = this.toKey(key);
    const validated = BoardSchema.parse(board);
    this.boards.set(mapKey, { board: structuredClone(validated), html });
    const dir = `memory://${key.repo}/${this.changeOf(key)}`;
    return {
      boardPath: `${dir}/board.json`,
      htmlPath: `${dir}/board.html`,
    };
  }

  async loadBoard(key: BoardKey): Promise<Board | null> {
    const entry = this.boards.get(this.toKey(key));
    return entry === undefined ? null : structuredClone(entry.board);
  }

  async loadBoardHtml(key: BoardKey): Promise<string | null> {
    const entry = this.boards.get(this.toKey(key));
    return entry === undefined ? null : entry.html;
  }
}
