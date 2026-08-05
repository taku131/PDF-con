import { useCallback, useRef, useState } from 'react'

/**
 * PDFファイルのドラッグ&ドロップ / ファイル選択ダイアログによる受け取りUI。
 *
 * 【他エージェントとのインターフェース（App.jsx から利用する想定）】
 *   <FileDropzone
 *     onFilesAdded={(files: File[]) => void}   // 検証済み（PDFとみなせる）Fileの配列
 *     onError={(message: string) => void}      // 非対応ファイルを弾いた際のエラーメッセージ
 *     disabled={boolean}                        // 省略可。処理中などにドロップを止めたい場合
 *   />
 *
 * このコンポーネントは「拡張子が.pdf、またはMIMEタイプがapplication/pdf」という
 * “その場でわかる”レベルの検証のみ行う。実際にPDFとして開けるかどうかの検証
 * （壊れたPDFの検出）は担当2側の validatePdfFile() の責務であり、ここでは行わない。
 */
export default function FileDropzone({ onFilesAdded, onError, disabled = false }) {
  const [isDragActive, setIsDragActive] = useState(false)
  const inputRef = useRef(null)

  const processFileList = useCallback(
    (fileList) => {
      const allFiles = Array.from(fileList ?? [])
      if (allFiles.length === 0) return

      const validFiles = []
      const rejectedNames = []

      for (const file of allFiles) {
        if (isLikelyPdf(file)) {
          validFiles.push(file)
        } else {
          rejectedNames.push(file.name)
        }
      }

      if (rejectedNames.length > 0 && typeof onError === 'function') {
        const list = rejectedNames.join(', ')
        onError(
          rejectedNames.length === 1
            ? `${list} はPDFファイルではないため追加できませんでした。`
            : `次のファイルはPDFファイルではないため追加できませんでした: ${list}`,
        )
      }

      if (validFiles.length > 0 && typeof onFilesAdded === 'function') {
        onFilesAdded(validFiles)
      }
    },
    [onFilesAdded, onError],
  )

  const handleDragOver = useCallback(
    (event) => {
      event.preventDefault()
      if (disabled) return
      setIsDragActive(true)
    },
    [disabled],
  )

  const handleDragLeave = useCallback((event) => {
    event.preventDefault()
    setIsDragActive(false)
  }, [])

  const handleDrop = useCallback(
    (event) => {
      event.preventDefault()
      setIsDragActive(false)
      if (disabled) return
      try {
        processFileList(event.dataTransfer?.files)
      } catch (err) {
        if (typeof onError === 'function') {
          onError('ファイルの読み込み中にエラーが発生しました。')
        }
      }
    },
    [disabled, processFileList, onError],
  )

  const handleInputChange = useCallback(
    (event) => {
      try {
        processFileList(event.target.files)
      } catch (err) {
        if (typeof onError === 'function') {
          onError('ファイルの読み込み中にエラーが発生しました。')
        }
      } finally {
        // 同じファイルを連続で選択してもonChangeが発火するようにリセットする
        event.target.value = ''
      }
    },
    [processFileList, onError],
  )

  const handleClick = useCallback(() => {
    if (disabled) return
    inputRef.current?.click()
  }, [disabled])

  const handleKeyDown = useCallback(
    (event) => {
      if (disabled) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        inputRef.current?.click()
      }
    },
    [disabled],
  )

  return (
    <div
      className={`file-dropzone${isDragActive ? ' file-dropzone--active' : ''}${
        disabled ? ' file-dropzone--disabled' : ''
      }`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
    >
      <p>PDFファイルをここにドラッグ&ドロップ、またはクリックして選択してください</p>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="application/pdf,.pdf"
        onChange={handleInputChange}
        disabled={disabled}
        style={{ display: 'none' }}
      />
    </div>
  )
}

/**
 * ファイルがPDFらしいかどうかを、拡張子とMIMEタイプだけで簡易判定する。
 * これはUI上で即座に弾くための軽量チェックであり、内容の正当性は保証しない。
 * @param {File} file
 * @returns {boolean}
 */
function isLikelyPdf(file) {
  if (!file) return false
  const nameLower = (file.name ?? '').toLowerCase()
  const hasExtension = nameLower.endsWith('.pdf')
  const hasMimeType = file.type === 'application/pdf'
  // ブラウザ/OSによってはtypeが空文字になることがあるため、拡張子が正しければ許容する
  return hasExtension || hasMimeType
}
