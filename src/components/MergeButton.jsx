import { useCallback, useState } from 'react';
import { mergePdfs } from '../lib/pdfMerge';

function buildDefaultFileNameBase() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `merged-${stamp}`;
}

// OS上でファイル名に使えない文字（Windows/macOS共通でNGな文字）を除去する
function sanitizeFileNameBase(name) {
  return name.replace(/[\\/:*?"<>|]/g, '').trim();
}

/**
 * ユーザー入力（拡張子なしの部分）から、最終的なダウンロードファイル名を組み立てる。
 * 空欄・記号のみの場合はタイムスタンプ由来のデフォルト名にフォールバックする。
 * ユーザーが誤って ".pdf" まで入力していても二重拡張子にしない。
 */
function resolveDownloadFileName(rawName) {
  const sanitized = sanitizeFileNameBase(rawName || '').replace(/\.pdf$/i, '');
  const base = sanitized || buildDefaultFileNameBase();
  return `${base}.pdf`;
}

/**
 * 「結合してダウンロード」ボタン＋ダウンロードファイル名の入力欄。
 *
 * props:
 * - items: { arrayBuffer, pages: number[] }[]  … mergePdfs にそのまま渡す結合対象
 * - disabled: boolean … 呼び出し元(App)が「0件」または「ページ範囲エラーあり」を判定してtrueにする
 *
 * ファイル名・結合中フラグ・結合エラーはこのコンポーネント内部で完結させる
 * （App側にmergedBlob等の状態を持たせず、ダウンロードトリガーまで自己完結させる設計）。
 */
export default function MergeButton({ items, disabled }) {
  const [isMerging, setIsMerging] = useState(false);
  const [error, setError] = useState(null);
  const [fileNameInput, setFileNameInput] = useState('');

  const handleClick = useCallback(async () => {
    if (isMerging || disabled) return; // 二重クリック防止

    setError(null);
    setIsMerging(true);
    try {
      const mergedBytes = await mergePdfs(items);
      const blob = new Blob([mergedBytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = resolveDownloadFileName(fileNameInput);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      // ダウンロードが開始されるまで少し待ってからURLを解放する
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error('PDFの結合に失敗しました', err);
      setError(err?.message || 'PDFの結合に失敗しました。ファイルを確認して再度お試しください。');
    } finally {
      setIsMerging(false);
    }
  }, [items, isMerging, disabled, fileNameInput]);

  return (
    <div className="merge-button-wrapper">
      <label className="merge-button-filename-label">
        ファイル名
        <span className="merge-button-filename-field">
          <input
            type="text"
            className="merge-button-filename-input"
            value={fileNameInput}
            onChange={(event) => setFileNameInput(event.target.value)}
            placeholder={buildDefaultFileNameBase()}
          />
          <span className="merge-button-filename-suffix">.pdf</span>
        </span>
      </label>
      <button
        type="button"
        className="merge-button"
        onClick={handleClick}
        disabled={disabled || isMerging}
      >
        {isMerging ? '結合中…' : '結合してダウンロード'}
      </button>
      {error && (
        <p className="merge-button-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
