import { useState } from 'react'
import FileItem from './FileItem.jsx'

/**
 * アップロード済みPDFファイルの一覧表示・並べ替えを担当するコンポーネント。
 * 追加ライブラリなしで HTML5 Drag and Drop API を使って順序入れ替えを実装している。
 *
 * 【props】
 *   files: FileEntry[]                                    // FileItem.jsx参照。表示順=結合順
 *   onReorder: (sourceIndex: number, destinationIndex: number) => void // ドラッグ&ドロップで並べ替えが起きた際に呼ばれる
 *   onPageRangeChange: (id: string, newRangeString: string) => void
 *   onRemoveFile?: (id: string) => void                    // 省略可。App.jsxのhandleRemoveFileに対応
 *
 * onReorder は「sourceIndexにあった要素をdestinationIndexの位置に移動する」という意図で呼ぶ。
 * 実際の配列の並べ替え（state更新）はApp.jsx側の責務とする
 * （このコンポーネントはfilesをそのまま描画するだけで、自身ではソートしない）。
 */
export default function FileList({ files, onReorder, onPageRangeChange, onRemoveFile }) {
  const [draggedIndex, setDraggedIndex] = useState(null)
  const [dragOverIndex, setDragOverIndex] = useState(null)

  if (!files || files.length === 0) {
    return null
  }

  const handleDragStart = (index) => (event) => {
    setDraggedIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    // Firefox対策: dataTransferに何かセットしないとドラッグが開始されないブラウザがある
    event.dataTransfer.setData('text/plain', String(index))
  }

  const handleDragOver = (index) => (event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (index !== dragOverIndex) {
      setDragOverIndex(index)
    }
  }

  const handleDragLeave = (index) => () => {
    setDragOverIndex((current) => (current === index ? null : current))
  }

  const handleDrop = (index) => (event) => {
    event.preventDefault()
    const fromIndex = draggedIndex ?? Number(event.dataTransfer.getData('text/plain'))
    setDraggedIndex(null)
    setDragOverIndex(null)
    if (Number.isNaN(fromIndex) || fromIndex === index) return
    if (typeof onReorder === 'function') {
      onReorder(fromIndex, index)
    }
  }

  const handleDragEnd = () => {
    setDraggedIndex(null)
    setDragOverIndex(null)
  }

  return (
    <ul className="file-list" role="list">
      {files.map((file, index) => (
        <li
          key={file.id}
          className={`file-list__row${draggedIndex === index ? ' file-list__row--dragging' : ''}${
            dragOverIndex === index && draggedIndex !== index ? ' file-list__row--drag-over' : ''
          }`}
          draggable
          onDragStart={handleDragStart(index)}
          onDragOver={handleDragOver(index)}
          onDragLeave={handleDragLeave(index)}
          onDrop={handleDrop(index)}
          onDragEnd={handleDragEnd}
        >
          <FileItem
            file={file}
            index={index}
            onPageRangeChange={onPageRangeChange}
            onRemove={onRemoveFile}
          />
        </li>
      ))}
    </ul>
  )
}
