import type { FactRiskSignal } from "../schemas/index.js";
import type { BoardLanguage } from "./render-html.js";

export interface SignalText {
  title: string;
  detail?: string;
}

type Kind = FactRiskSignal["kind"];
type SignalOf<K extends Kind> = Extract<FactRiskSignal, { kind: K }>;

// Keyed by kind, so a new kind of signal does not compile until every language words it.
type Wording = { readonly [K in Kind]: (signal: SignalOf<K>) => SignalText };

type SuspectedSecret = SignalOf<"secret-suspect">["secret"];

const counts = ({ added, removed }: { added: number; removed: number }): string =>
  `+${added} -${removed}`;

const list = (names: ReadonlyArray<string>): string => names.join(", ");

function publicApiDetail(
  { previousPath, removed, changed, added }: SignalOf<"public-api">,
  words: { renamedFrom: string; removed: string; changed: string; added: string },
): string {
  return [
    ...(previousPath !== undefined ? [`${words.renamedFrom}${previousPath}`] : []),
    ...(removed.length > 0 ? [`${words.removed}${list(removed)}`] : []),
    ...(changed.length > 0 ? [`${words.changed}${list(changed)}`] : []),
    ...(added.length > 0 ? [`${words.added}${list(added)}`] : []),
  ].join("; ");
}

const ENGLISH_SECRETS: Readonly<Record<SuspectedSecret, string>> = {
  "aws-access-key": "Possible AWS access key detected",
  "github-token": "Possible GitHub token detected",
  "private-key-header": "Private key header detected",
  "hardcoded-literal": "Possible hardcoded secret literal detected",
};

const JAPANESE_SECRETS: Readonly<Record<SuspectedSecret, string>> = {
  "aws-access-key": "AWS アクセスキーの疑い",
  "github-token": "GitHub トークンの疑い",
  "private-key-header": "秘密鍵のヘッダを検出",
  "hardcoded-literal": "直書きされたシークレットの疑い",
};

const ENGLISH: Wording = {
  "dependency-new": ({ path, packages }) => ({
    title: `New dependency added in ${path}`,
    detail: `Added: ${list(packages)}`,
  }),
  "dependency-major": ({ path, packages }) => ({
    title: `Major dependency upgrade in ${path}`,
    detail: `Upgraded: ${list(packages)}`,
  }),
  "db-migration": ({ path }) => ({ title: `Database migration or schema changed: ${path}` }),
  "config-env": ({ path, subject }) =>
    subject === "environment"
      ? { title: `Environment or configuration changed: ${path}` }
      : {
          title: `Behavvy settings changed: ${path}`,
          detail: "They decide which files boards leave out and which risks boards report.",
        },
  "ci-deploy": ({ evidence }) => ({
    title: `CI or deployment configuration changed (${evidence.length} ${evidence.length === 1 ? "file" : "files"})`,
  }),
  "auth-permission": ({ path }) => ({
    title: `Authentication or permission path changed: ${path}`,
  }),
  "public-api": (signal) => ({
    title: `Public API changed in ${signal.path}`,
    detail: publicApiDetail(signal, {
      renamedFrom: "Renamed from ",
      removed: "Removed: ",
      changed: "Changed: ",
      added: "Added: ",
    }),
  }),
  "test-deletion": ({ path, deletedImplementations }) => ({
    title: `Test file deleted: ${path}`,
    ...(deletedImplementations.length > 0
      ? { detail: `Implementation also deleted: ${list(deletedImplementations)}` }
      : {}),
  }),
  "test-insufficient": ({ changedLines }) => ({
    title: `Large code change (${changedLines} lines) without test updates`,
  }),
  "secret-suspect": ({ path, secret }) => ({
    title: `${ENGLISH_SECRETS[secret]} in ${path}`,
    detail: ENGLISH_SECRETS[secret],
  }),
  "over-engineering": ({ path, name, abstraction, implementation }) => ({
    title: `Single-implementation abstraction "${name}" in ${path}`,
    detail: `New ${abstraction} "${name}" has only 1 implementation (${implementation.path}:${implementation.name}).`,
  }),
  "test-disabled": (signal) => ({
    title: `Test disabled in ${signal.path}`,
    detail: `Disabling markers: ${counts(signal)}`,
  }),
  "assertion-removed": (signal) => ({
    title: `Assertions removed in ${signal.path}`,
    detail: `Assertions: ${counts(signal)}`,
  }),
  "expectation-changed": (signal) => ({
    title: `Expectations changed in ${signal.path}`,
    detail: `Assertions: ${counts(signal)}`,
  }),
  "snapshot-bulk-update": ({ removedLines }) => ({
    title: `Snapshots updated in bulk (${removedLines} lines removed)`,
  }),
  "check-suppressed": (signal) => ({
    title: `Checks suppressed in ${signal.path}`,
    detail: `Suppressions: ${counts(signal)}`,
  }),
  "schema-definition": ({ path }) => ({ title: `Schema definition changed: ${path}` }),
  "module-dependency-new": ({ from, to }) => ({ title: `New module dependency: ${from} -> ${to}` }),
};

const JAPANESE: Wording = {
  "dependency-new": ({ path, packages }) => ({
    title: `依存パッケージを追加: ${path}`,
    detail: `追加: ${list(packages)}`,
  }),
  "dependency-major": ({ path, packages }) => ({
    title: `依存パッケージをメジャー更新: ${path}`,
    detail: `更新: ${list(packages)}`,
  }),
  "db-migration": ({ path }) => ({ title: `DB マイグレーションまたはスキーマを変更: ${path}` }),
  "config-env": ({ path, subject }) =>
    subject === "environment"
      ? { title: `環境変数または設定を変更: ${path}` }
      : {
          title: `Behavvy の設定を変更: ${path}`,
          detail: "ボードから外すファイルと、ボードに出すリスクが、この設定で決まります。",
        },
  "ci-deploy": ({ evidence }) => ({
    title: `CI またはデプロイの設定を変更（${evidence.length} ファイル）`,
  }),
  "auth-permission": ({ path }) => ({ title: `認証または権限に関わるファイルを変更: ${path}` }),
  "public-api": (signal) => ({
    title: `公開 API を変更: ${signal.path}`,
    detail: publicApiDetail(signal, {
      renamedFrom: "改名元: ",
      removed: "削除: ",
      changed: "変更: ",
      added: "追加: ",
    }),
  }),
  "test-deletion": ({ path, deletedImplementations }) => ({
    title: `テストファイルを削除: ${path}`,
    ...(deletedImplementations.length > 0
      ? { detail: `実装も削除: ${list(deletedImplementations)}` }
      : {}),
  }),
  "test-insufficient": ({ changedLines }) => ({
    title: `テストの更新がない大きなコード変更（${changedLines} 行）`,
  }),
  "secret-suspect": ({ path, secret }) => ({
    title: `${JAPANESE_SECRETS[secret]}: ${path}`,
    detail: JAPANESE_SECRETS[secret],
  }),
  "over-engineering": ({ path, name, implementation }) => ({
    title: `実装が 1 つしかない抽象「${name}」を追加: ${path}`,
    detail: `新しい抽象「${name}」の実装は 1 つだけ（${implementation.path}:${implementation.name}）`,
  }),
  "test-disabled": (signal) => ({
    title: `テストを無効化: ${signal.path}`,
    detail: `無効化の指定: ${counts(signal)}`,
  }),
  "assertion-removed": (signal) => ({
    title: `アサーションを削除: ${signal.path}`,
    detail: `アサーション: ${counts(signal)}`,
  }),
  "expectation-changed": (signal) => ({
    title: `期待値を変更: ${signal.path}`,
    detail: `アサーション: ${counts(signal)}`,
  }),
  "snapshot-bulk-update": ({ removedLines }) => ({
    title: `スナップショットを一括更新（${removedLines} 行を削除）`,
  }),
  "check-suppressed": (signal) => ({
    title: `チェックを抑制: ${signal.path}`,
    detail: `抑制の指定: ${counts(signal)}`,
  }),
  "schema-definition": ({ path }) => ({ title: `スキーマ定義を変更: ${path}` }),
  "module-dependency-new": ({ from, to }) => ({
    title: `モジュール間の依存を追加: ${from} -> ${to}`,
  }),
};

const WORDINGS: Readonly<Record<BoardLanguage, Wording>> = { en: ENGLISH, ja: JAPANESE };

/** Words a deterministic signal for a reader of `language`. The text is plain, not escaped. */
export function describeSignal(signal: FactRiskSignal, language: BoardLanguage): SignalText {
  // The table pairs each kind with its own signal, which TypeScript cannot follow through a lookup.
  const describe = WORDINGS[language][signal.kind] as (signal: FactRiskSignal) => SignalText;
  return describe(signal);
}
