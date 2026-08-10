import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import FileDropzone from './components/FileDropzone';
import FileList from './components/FileList';
import PagePreviewGrid from './components/PagePreviewGrid';
import MergeSection from './components/MergeSection';
import SplitSection from './components/SplitSection';
import { parsePageRange } from './lib/pageRange';
import { validatePdfFile, getPdfInfo } from './lib/pdfThumbnail';

/**
 * ページの結合順序は2段階で決まる。
 * 1. 自然順（naturalPages）: ファイルの並び順 × 各ファイルのページ範囲指定 から機械的に算出。
 * 2. 手動順（pageOrder）: プレビューでユーザーがドラッグして並べ替えた結果（ファイルをまたぐ
 *    入れ替え＝インターリーブも許容する）。ページIDの配列として保持し、naturalPagesに存在する
 *    IDだけを採用、新規に増えたページはpageOrderの末尾に追記する形で自然順とマージする
 *    （resolveOrderedPages参照）。ファイル削除・範囲変更で消えたページのIDは自動的に無視される。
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
  // 画面モード。'merge'（結合）と'split'（分割）を切り替える。
  // 切り替えても各モードのstateはメモリ上に保持されたままで、表示/非表示だけが変わる。
  const [mode, setMode] = useState('merge');

  // ファイル一覧。配列の並び順がそのまま結合順になる。
  // 各要素: { id, file, name, arrayBuffer, pageCount, doc, pageRangeString, pages, rangeError }
  const [files, setFiles] = useState([]);

  // 画面上部に表示するエラーメッセージ一覧（壊れたPDF、読み込み失敗など）
  const [globalErrors, setGlobalErrors] = useState([]);

  // ファイル追加時の検証・読み込み中フラグ（複数ファイル同時ドロップ時のローディング表示用）
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);

  // プレビューでの手動並べ替え結果（ページIDの配列）。空配列は「自然順のまま」を意味する。
  const [pageOrder, setPageOrder] = useState([]);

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
   * 自然順のページリスト。
   * ファイル順 × 各ファイルの解決済みページ番号でフラット化する。
   * ファイルの並び替え・ページ範囲変更のたびに再計算される（手動並べ替えの土台）。
   */
  const naturalPages = useMemo(() => {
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
   * 実際の結合・プレビュー順序。pageOrder（手動並べ替え）が指定されていれば
   * それを優先しつつ、naturalPagesにもう存在しないIDは除外し、
   * pageOrderにまだ無い新規ページ（ファイル追加・範囲変更で増えた分）は末尾に追加する。
   */
  const orderedPages = useMemo(() => {
    if (pageOrder.length === 0) return naturalPages;
    const byId = new Map(naturalPages.map((page) => [page.id, page]));
    const result = [];
    const seen = new Set();
    for (const id of pageOrder) {
      const page = byId.get(id);
      if (page) {
        result.push(page);
        seen.add(id);
      }
    }
    for (const page of naturalPages) {
      if (!seen.has(page.id)) result.push(page);
    }
    return result;
  }, [naturalPages, pageOrder]);

  /**
   * プレビュー上でのページ並べ替え（ファイルをまたぐ入れ替えも許容）。
   * 現在の表示順(orderedPages)を基準に移動後のID配列を作り、pageOrderとして保存する。
   */
  const handlePageReorder = useCallback(
    (sourceIndex, destinationIndex) => {
      if (
        sourceIndex == null ||
        destinationIndex == null ||
        sourceIndex === destinationIndex ||
        sourceIndex < 0 ||
        sourceIndex >= orderedPages.length ||
        destinationIndex < 0 ||
        destinationIndex >= orderedPages.length
      ) {
        return;
      }
      const nextIds = orderedPages.map((page) => page.id);
      const [moved] = nextIds.splice(sourceIndex, 1);
      nextIds.splice(destinationIndex, 0, moved);
      setPageOrder(nextIds);
    },
    [orderedPages]
  );

  /**
   * mergePdfs への入力（ページ単位のフラットな配列）。
   * orderedPages の順序をそのまま結合順として渡す（ファイルをまたぐ順序も反映される）。
   */
  const mergeItems = useMemo(
    () =>
      orderedPages.map((page) => ({
        sourceId: page.fileId,
        arrayBuffer: page.arrayBuffer,
        pageNumber: page.pageNumber,
      })),
    [orderedPages]
  );

  const hasRangeError = files.some((entry) => entry.rangeError);
  const mergeDisabled = files.length === 0 || hasRangeError;

  return (
    <div className="app">
      <header className="app-header">
        <h1>PDF結合・分割ツール</h1>
        <p className="app-subtitle">
          複数のPDFを選んだ順番・ページ範囲で1つに結合、または1つのPDFを複数ファイルに分割します。ファイルは外部に送信されず、すべてブラウザ内で処理されます。
        </p>
      </header>

      <div className="mode-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'merge'}
          className={`mode-tabs__button${mode === 'merge' ? ' mode-tabs__button--active' : ''}`}
          onClick={() => setMode('merge')}
        >
          結合
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'split'}
          className={`mode-tabs__button${mode === 'split' ? ' mode-tabs__button--active' : ''}`}
          onClick={() => setMode('split')}
        >
          分割
        </button>
      </div>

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
        {mode === 'merge' && (
          <>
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

            {orderedPages.length > 0 && (
              <section className="section">
                <h2>結合後のページプレビュー</h2>
                <p className="section-hint">ページをドラッグすると、ファイルをまたいで順序を入れ替えられます。</p>
                <PagePreviewGrid pages={orderedPages} onReorder={handlePageReorder} />
              </section>
            )}

            <section className="section merge-section">
              <MergeSection items={mergeItems} disabled={mergeDisabled} />
              {hasRangeError && (
                <p className="merge-hint">ページ範囲の指定に誤りがあるファイルがあります。修正してください。</p>
              )}
            </section>
          </>
        )}

        {mode === 'split' && <SplitSection />}
      </main>
    </div>
  );
}
