import type { FactRiskSignal } from "../schemas/index.js";

type Rewrite = readonly [pattern: RegExp, replacement: string];

const ASSERTION_COUNTS: Rewrite = [/^Assertions: /, "アサーション: "];

// Keyed by kind, so a new kind of signal does not compile until it has its Japanese wording.
const REWRITES: Readonly<Record<FactRiskSignal["kind"], ReadonlyArray<Rewrite>>> = {
  "dependency-new": [
    [/^New dependency added in /, "依存パッケージを追加: "],
    [/^Added: /, "追加: "],
  ],
  "dependency-major": [
    [/^Major dependency upgrade in /, "依存パッケージをメジャー更新: "],
    [/^Upgraded: /, "更新: "],
  ],
  "db-migration": [
    [/^Database migration or schema changed: /, "DB マイグレーションまたはスキーマを変更: "],
  ],
  "config-env": [
    [/^Environment or configuration changed: /, "環境変数または設定を変更: "],
    [/^Behavvy settings changed: /, "Behavvy の設定を変更: "],
    [
      /^They decide which files boards leave out and which risks boards report\.$/,
      "ボードから外すファイルと、ボードに出すリスクが、この設定で決まります。",
    ],
  ],
  "ci-deploy": [
    [
      /^CI or deployment configuration changed \((\d+) files?\)$/,
      "CI またはデプロイの設定を変更（$1 ファイル）",
    ],
  ],
  "auth-permission": [
    [/^Authentication or permission path changed: /, "認証または権限に関わるファイルを変更: "],
  ],
  // The names of several changes are joined in one detail.
  "public-api": [
    [/^Public API changed in /, "公開 API を変更: "],
    [/(^|; )Renamed from /, "$1改名元: "],
    [/(^|; )Removed: /, "$1削除: "],
    [/(^|; )Changed: /, "$1変更: "],
    [/(^|; )Added: /, "$1追加: "],
  ],
  "test-deletion": [
    [/^Test file deleted: /, "テストファイルを削除: "],
    [/^Implementation also deleted: /, "実装も削除: "],
  ],
  "test-insufficient": [
    [
      /^Large code change \((\d+) lines\) without test updates$/,
      "テストの更新がない大きなコード変更（$1 行）",
    ],
  ],
  "secret-suspect": [
    [/^(.+? detected) in /, "$1: "],
    [/^Possible AWS access key detected/, "AWS アクセスキーの疑い"],
    [/^Possible GitHub token detected/, "GitHub トークンの疑い"],
    [/^Private key header detected/, "秘密鍵のヘッダを検出"],
    [/^Possible hardcoded secret literal detected/, "直書きされたシークレットの疑い"],
  ],
  "over-engineering": [
    [
      /^Single-implementation abstraction "(.+?)" in (.+)$/s,
      "実装が 1 つしかない抽象「$1」を追加: $2",
    ],
    [
      /^New (?:interface|abstract-class|trait) "(.+?)" has only 1 implementation \((.+)\)\.$/s,
      "新しい抽象「$1」の実装は 1 つだけ（$2）",
    ],
  ],
  "test-disabled": [
    [/^Test disabled in /, "テストを無効化: "],
    [/^Disabling markers: /, "無効化の指定: "],
  ],
  "assertion-removed": [[/^Assertions removed in /, "アサーションを削除: "], ASSERTION_COUNTS],
  "expectation-changed": [[/^Expectations changed in /, "期待値を変更: "], ASSERTION_COUNTS],
  "snapshot-bulk-update": [
    [
      /^Snapshots updated in bulk \((\d+) lines removed\)$/,
      "スナップショットを一括更新（$1 行を削除）",
    ],
  ],
  "check-suppressed": [
    [/^Checks suppressed in /, "チェックを抑制: "],
    [/^Suppressions: /, "抑制の指定: "],
  ],
  "schema-definition": [[/^Schema definition changed: /, "スキーマ定義を変更: "]],
  "module-dependency-new": [[/^New module dependency: /, "モジュール間の依存を追加: "]],
};

/**
 * Puts the fixed English wording of a deterministic signal in Japanese for display. Text no rewrite
 * matches, as on a board made by another version, stays as it is.
 */
export function toJapaneseSignal(signal: FactRiskSignal): FactRiskSignal {
  const translate = (text: string): string =>
    REWRITES[signal.kind].reduce(
      (current, [pattern, replacement]) => current.replace(pattern, replacement),
      text,
    );
  return {
    ...signal,
    title: translate(signal.title),
    ...(signal.detail !== undefined ? { detail: translate(signal.detail) } : {}),
  };
}
