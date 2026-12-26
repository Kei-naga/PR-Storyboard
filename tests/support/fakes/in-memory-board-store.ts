import {
  type BoardKey,
  type BoardStore,
  changeSegment,
  type SavedBoardPaths,
} from "../../../src/core/ports/index.js";
import { type Board, BoardSchema } from "../../../src/core/schemas/index.js";

export class InMemoryBoardStore implements BoardStore {
  private readonly boards = new Map<string, { board: Board; html: string }>();

  private toKey(key: BoardKey): string {
    return `${key.repo.toLowerCase()}/${changeSegment(key)}`;
  }

  async saveBoard(key: BoardKey, board: Board, html: string): Promise<SavedBoardPaths> {
    const mapKey = this.toKey(key);
    const validated = BoardSchema.parse(board);
    this.boards.set(mapKey, { board: structuredClone(validated), html });
    const dir = `memory://${key.repo}/${changeSegment(key)}`;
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
