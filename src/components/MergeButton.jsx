import { useCallback, useState } from 'react';
import { mergePdfs } from '../lib/pdfMerge';

/**
 * [担当2のインターフェース仮定]
 * mergePdfs(items: { arrayBuffer, pages: number[] }[]): Promise<Uint8Array>
 * 未実装のため、上記シグネチャを前提に呼び出している。
 */

function buildDownloadFileName() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `merged-${stamp}.pdf`;
}

/**
 * 「結合してダウンロード」ボタン。
 *
 * props:
 * - items: { arrayBuffer, pages: number[] }[]  … mergePdfs にそのまま渡す結合対象
 * - disabled: boolean … 呼び出し元(App)が「0件」または「ページ範囲エラーあり」を判定してtrueにする
 *
 * 結合中フラグ・結合エラーはこのコンポーネント内部で完結させる
 * （App側にmergedBlob等の状態を持たせず、ダウンロードトリガーまで自己完結させる設計）。
 */
export default function MergeButton({ items, disabled }) {
  const [isMerging, setIsMerging] = useState(false);
  const [error, setError] = useState(null);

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
      link.download = buildDownloadFileName();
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
  }, [items, isMerging, disabled]);

  return (
    <div className="merge-button-wrapper">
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
