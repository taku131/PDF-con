import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FileDropzone from './components/FileDropzone';
import FileList from './components/FileList';
import PagePreviewGrid from './components/PagePreviewGrid';
import MergeButton from './components/MergeButton';
import { parsePageRange } from './lib/pageRange';
import { validatePdfFile, getPdfInfo } from './lib/pdfThumbnail';

/**
 * ============================================================================
 * 他エージェント成果物への依存（未実装のため、以下のインターフェースを仮定してコードを書いている）
 * ============================================================================
 *
 * [担当1: 基盤・ファイル管理]
 * - FileDropzone: props = { onFilesAdded(fileArray: File[]), onError(message: string) }
 * - FileList:     props = { files, onReorder(sourceIndex, destinationIndex),
 *                            onPageRangeChange(fileId, rangeString), onRemoveFile(fileId) }
 *                 ※ onReorder のシグネチャはD&Dリストで一般的な (sourceIndex, destinationIndex) を仮定。
 *                    onRemoveFile はタスク仕様に明記が無いため、あれば使う想定の追加提案。
 *                    ※ FileList/FileItem/FileDropzone は本ファイル作成時点でまだ未実装（統合時に要確認）。
 * - parsePageRange(rangeString, totalPages): src/lib/pageRange.js が実装済みだったため実物を確認して合わせた。
 *                    例外は投げず `{ pages: number[] | null, error: string | null }` を返す。
 *                    成功時 error===null、失敗時 pages===null。空文字列/undefinedは全ページ扱い。
 *
 * [担当2: PDF処理・サムネイル]
 * - validatePdfFile(file: File): Promise<{ ok: boolean, pageCount?: number, error?: string }>
 * - getPdfInfo(arrayBuffer): ページ数取得用。仕様上は pageCount のみだが、サムネイル描画に
 *   pdfjs の doc オブジェクトが別途必要になるため、{ pageCount, doc? } を返す拡張を仮定した。
 *   doc が返らない場合でも pageCount のみで動作するようフォールバックしている。
 * - PagePreviewGrid: props = { pages: { id, fileId, fileName, pageNumber, doc, arrayBuffer }[] }
 *   結合順にフラット化した「ページ単位」のリストを渡す想定。
 * - mergePdfs(items: { arrayBuffer, pages: number[] }[]): Promise<Uint8Array>
 *   ※ MergeButton 側で呼び出す。App からは items（ファイル単位の配列）だけを渡す。
 *
 * これらの命名・シグネチャは本体が3エージェントの成果物を統合する際に調整される前提。
 * ============================================================================
 */

function createFileId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * ページ範囲文字列をパースし、UI用に正規化する。
 * parsePageRange は例外を投げず { pages: number[] | null, error: string | null } を返す実装
 * （src/lib/pageRange.js で確認済み）。エラー時は pages が null で返るため、
 * UI側で扱いやすいよう空配列にフォールバックする。
 */
function resolvePageRange(rangeString, pageCount) {
  const { pages, error } = parsePageRange(rangeString, pageCount);
  return { pages: pages ?? [], error: error ?? null };
}

export default function App() {
  // ファイル一覧。配列の並び順がそのまま結合順になる。
  // 各要素: { id, file, name, arrayBuffer, pageCount, doc, pageRangeString, pages, rangeError }
  const [files, setFiles] = useState([]);

  // 画面上部に表示するエラーメッセージ一覧（壊れたPDF、読み込み失敗など）
  const [globalErrors, setGlobalErrors] = useState([]);

  // ファイル追加時の検証・読み込み中フラグ（複数ファイル同時ドロップ時のローディング表示用）
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);

  const dismissGlobalError = useCallback((index) => {
    setGlobalErrors((prev) => prev.filter((_, i) => i !== index));
  }, []);

  /**
   * FileDropzone から新規ファイルが渡されたときの処理。
   * 1. validatePdfFile で壊れたPDFを検知（NGなら一覧に加えずエラー表示）
   * 2. getPdfInfo でページ数（と可能ならdoc）を取得
   * 3. 初期ページ範囲は空文字列（＝全ページ）としてstateに追加
   */
  const handleFilesAdded = useCallback(async (incomingFiles) => {
    if (!incomingFiles || incomingFiles.length === 0) return;

    setIsProcessingFiles(true);
    const newErrors = [];
    const newEntries = [];

    for (const file of incomingFiles) {
      try {
        const validation = await validatePdfFile(file);
        if (!validation || !validation.ok) {
          newErrors.push(
            `${file.name}: ${validation?.error || '壊れているか、対応していないPDFファイルです。'}`
          );
          continue;
        }

        const arrayBuffer = await file.arrayBuffer();

        let pageCount = validation.pageCount;
        let doc = null;
        try {
          const info = await getPdfInfo(arrayBuffer);
          if (info) {
            if (typeof info.pageCount === 'number') pageCount = info.pageCount;
            if (info.doc) doc = info.doc;
          }
        } catch (infoErr) {
          // ページ数はvalidatePdfFileの結果にフォールバックし、致命的エラーにはしない
          console.warn(`${file.name}: ページ情報の取得に失敗しました`, infoErr);
        }

        if (!pageCount || pageCount <= 0) {
          newErrors.push(`${file.name}: ページ数を取得できませんでした。`);
          continue;
        }

        const { pages, error: rangeError } = resolvePageRange('', pageCount);

        newEntries.push({
          id: createFileId(),
          file,
          name: file.name,
          arrayBuffer,
          pageCount,
          doc,
          pageRangeString: '',
          pages,
          rangeError,
        });
      } catch (err) {
        console.error(`${file.name}: 読み込み中にエラーが発生しました`, err);
        newErrors.push(
          `${file.name}: 読み込み中にエラーが発生しました (${err?.message || '不明なエラー'})`
        );
      }
    }

    if (newEntries.length > 0) {
      setFiles((prev) => [...prev, ...newEntries]);
    }
    if (newErrors.length > 0) {
      setGlobalErrors((prev) => [...prev, ...newErrors]);
    }
    setIsProcessingFiles(false);
  }, []);

  const handleDropzoneError = useCallback((message) => {
    setGlobalErrors((prev) => [...prev, message]);
  }, []);

  /**
   * ファイルの並べ替え。FileList側のD&D実装から
   * (sourceIndex, destinationIndex) が渡される想定。
   */
  const handleReorder = useCallback((sourceIndex, destinationIndex) => {
    setFiles((prev) => {
      if (
        sourceIndex == null ||
        destinationIndex == null ||
        sourceIndex === destinationIndex ||
        sourceIndex < 0 ||
        sourceIndex >= prev.length ||
        destinationIndex < 0 ||
        destinationIndex >= prev.length
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(sourceIndex, 1);
      next.splice(destinationIndex, 0, moved);
      return next;
    });
  }, []);

  /**
   * 個別ファイルのページ範囲テキストが変更されたときの処理。
   * 対象ファイルの pages / rangeError を再計算する。
   */
  const handlePageRangeChange = useCallback((fileId, rangeString) => {
    setFiles((prev) =>
      prev.map((entry) => {
        if (entry.id !== fileId) return entry;
        const { pages, error } = resolvePageRange(rangeString, entry.pageCount);
        return { ...entry, pageRangeString: rangeString, pages, rangeError: error };
      })
    );
  }, []);

  const handleRemoveFile = useCallback((fileId) => {
    setFiles((prev) => {
      const removed = prev.find((entry) => entry.id === fileId);
      // pdfjsのPDFDocumentProxyは明示的にdestroyしないとメモリに残り続けるため、
      // 一覧から外すタイミングで解放する。
      removed?.doc?.destroy().catch(() => {});
      return prev.filter((entry) => entry.id !== fileId);
    });
  }, []);

  // filesの最新値をアンマウント時クリーンアップから参照するためのref
  const filesRef = useRef(files);
  filesRef.current = files;

  useEffect(() => {
    return () => {
      for (const entry of filesRef.current) {
        entry.doc?.destroy().catch(() => {});
      }
    };
  }, []);

  /**
   * 結合順のページリスト（プレビュー用）。
   * ファイル順 × 各ファイルの解決済みページ番号でフラット化する。
   * これがアプリの中核ロジック: ファイルの並び替え・ページ範囲変更のたびに再計算される。
   */
  const previewPages = useMemo(() => {
    const result = [];
    for (const entry of files) {
      entry.pages.forEach((pageNumber, pageIndex) => {
        result.push({
          // pages は重複ページ番号（例: "1,1"）を許容するため、pageNumberだけでは
          // key衝突が起きうる。ファイル内での出現順indexも含めて一意にする。
          id: `${entry.id}-p${pageNumber}-${pageIndex}`,
          fileId: entry.id,
          fileName: entry.name,
          pageNumber,
          doc: entry.doc,
          arrayBuffer: entry.arrayBuffer,
        });
      });
    }
    return result;
  }, [files]);

  /**
   * mergePdfs への入力（ファイル単位: { arrayBuffer, pages: number[] }[]）。
   * previewPages とは異なり、ファイル単位の粒度を保ったまま渡す（mergePdfsの仕様に合わせる）。
   */
  const mergeItems = useMemo(
    () => files.map((entry) => ({ arrayBuffer: entry.arrayBuffer, pages: entry.pages })),
    [files]
  );

  const hasRangeError = files.some((entry) => entry.rangeError);
  const mergeDisabled = files.length === 0 || hasRangeError;

  return (
    <div className="app">
      <header className="app-header">
        <h1>PDF結合ツール</h1>
        <p className="app-subtitle">
          複数のPDFを選んだ順番・ページ範囲で1つに結合します。ファイルは外部に送信されず、すべてブラウザ内で処理されます。
        </p>
      </header>

      {globalErrors.length > 0 && (
        <div className="error-banner" role="alert">
          {globalErrors.map((message, index) => (
            <div className="error-banner-item" key={`${message}-${index}`}>
              <span>{message}</span>
              <button
                type="button"
                className="error-banner-dismiss"
                onClick={() => dismissGlobalError(index)}
                aria-label="エラーを閉じる"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <main className="app-main">
        <section className="section">
          <FileDropzone onFilesAdded={handleFilesAdded} onError={handleDropzoneError} />
          {isProcessingFiles && <p className="loading-text">ファイルを読み込み中…</p>}
        </section>

        {files.length > 0 && (
          <section className="section">
            <h2>ファイル一覧</h2>
            <FileList
              files={files}
              onReorder={handleReorder}
              onPageRangeChange={handlePageRangeChange}
              onRemoveFile={handleRemoveFile}
            />
          </section>
        )}

        {previewPages.length > 0 && (
          <section className="section">
            <h2>結合後のページプレビュー</h2>
            <PagePreviewGrid pages={previewPages} />
          </section>
        )}

        <section className="section merge-section">
          <MergeButton items={mergeItems} disabled={mergeDisabled} />
          {hasRangeError && (
            <p className="merge-hint">ページ範囲の指定に誤りがあるファイルがあります。修正してください。</p>
          )}
        </section>
      </main>
    </div>
  );
}
