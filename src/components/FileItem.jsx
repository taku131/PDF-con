/**
 * ファイル1件分の表示・操作を担当する行コンポーネント。
 * 並べ替え用のドラッグハンドラは親（FileList.jsx）が付与する前提。
 *
 * 【FileEntry のデータ構造】
 * App.jsx（担当3の実装、src/App.jsx）が実際に管理しているstateの形に合わせている。
 *   {
 *     id: string,                    // 一覧内で一意なID（crypto.randomUUID()等）
 *     file: File,                    // 元のFileオブジェクト
 *     name: string,                  // 表示用ファイル名（通常 file.name）
 *     arrayBuffer: ArrayBuffer,      // 結合処理（pdfMerge.js）用の生データ
 *     pageCount: number,             // 総ページ数。App.jsx側でvalidatePdfFile/getPdfInfoにより
 *                                    // 取得済みのものだけがこの一覧に入る想定（壊れたPDFは
 *                                    // globalErrorsに回され、files一覧には追加されない）
 *     doc: object | null,            // pdfjsのPDFDocumentProxy（サムネイル用。ここでは未使用）
 *     pageRangeString: string,       // 現在入力されているページ範囲文字列（空文字列 = 全ページ）
 *     pages: number[],               // pageRangeStringをparsePageRangeで解決した結果（App.jsx側で計算済み）
 *     rangeError: string | null,     // ページ範囲のバリデーションエラー（App.jsx側でparsePageRangeにより計算済み）
 *   }
 * pageCountが未判明（=まだ検証中）のケースにも防御的に対応し、"確認中..." を表示する。
 * また、将来的に壊れたPDFをファイル単位でこの一覧に含める設計に変わった場合に備え、
 * file.validationError が渡されていればそれを優先表示するフォールバックも残している。
 *
 * 【props】
 *   file: FileEntry
 *   index: number
 *   onPageRangeChange: (id: string, newRangeString: string) => void  // App.jsxのhandlePageRangeChangeに対応
 *   onRemove?: (id: string) => void  // 省略可。FileList.jsxが自身の onRemoveFile prop をここに渡す
 */
export default function FileItem({ file, index, onPageRangeChange, onRemove }) {
  const { id, name, pageCount, pageRangeString, rangeError, validationError } = file

  const handleRangeInputChange = (event) => {
    onPageRangeChange(id, event.target.value)
  }

  return (
    <div className="file-item" data-file-id={id}>
      <span className="file-item__handle" aria-hidden="true" title="ドラッグで並べ替え">
        ⠿
      </span>
      <span className="file-item__index">{index + 1}</span>
      <div className="file-item__body">
        <span className="file-item__name" title={name}>
          {name}
        </span>

        {validationError ? (
          <p className="file-item__error" role="alert">
            {name} は開けませんでした。ファイルが破損しているか、PDF形式ではありません。
            {validationError ? `（詳細: ${validationError}）` : ''}
          </p>
        ) : (
          <>
            <span className="file-item__page-count">
              {typeof pageCount === 'number' ? `全${pageCount}ページ` : 'ページ数を確認中...'}
            </span>
            <label className="file-item__range-label">
              ページ範囲
              <input
                type="text"
                className="file-item__range-input"
                placeholder="例: 1-3,5,8-10（空欄で全ページ）"
                value={pageRangeString ?? ''}
                onChange={handleRangeInputChange}
                aria-invalid={Boolean(rangeError)}
              />
            </label>
            {rangeError && (
              <p className="file-item__error" role="alert">
                {rangeError}
              </p>
            )}
          </>
        )}
      </div>
      {typeof onRemove === 'function' && (
        <button
          type="button"
          className="file-item__remove"
          onClick={() => onRemove(id)}
          aria-label={`${name} を一覧から削除`}
        >
          ×
        </button>
      )}
    </div>
  )
}
