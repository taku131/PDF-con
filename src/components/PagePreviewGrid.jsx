import { useEffect, useState } from 'react';
import { getPdfInfo, renderPageThumbnail } from '../lib/pdfThumbnail';

/**
 * 結合前プレビュー用のグリッド表示コンポーネント。
 * サムネイル生成（pdfThumbnail.js の呼び出し）はコンポーネント内部の useEffect で行う。
 * doc（なければ arrayBuffer から取得）と pageNumber を受け取り、1ページずつ遅延描画する。
 *
 * 【propsの形】
 * pages: Array<{
 *   id: string,                // 一意キー
 *   fileId: string,            // どのファイル由来か
 *   fileName: string,          // 表示用ファイル名
 *   pageNumber: number,        // そのファイル内での1始まりページ番号
 *   doc?: PDFDocumentProxy,    // pdfThumbnail.getPdfInfo() が返す doc（あれば優先して使う）
 *   arrayBuffer?: ArrayBuffer, // doc が無い場合、これから getPdfInfo() で doc を取得する
 * }>
 * onReorder?: (sourceIndex: number, destinationIndex: number) => void
 *   ページのドラッグ&ドロップ並べ替えが起きた際に呼ばれる（ファイルをまたぐ移動も許容）。
 *   省略時はドラッグ操作自体を無効化する。
 *
 * doc・arrayBuffer のどちらも無いページはエラー表示にする。
 */

function PagePreviewItem({ item }) {
  const [state, setState] = useState({ status: 'loading', thumbnailUrl: null, error: null });

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading', thumbnailUrl: null, error: null });

    async function generate() {
      try {
        let doc = item.doc;
        if (!doc) {
          if (!item.arrayBuffer) {
            throw new Error('PDFデータがありません');
          }
          const info = await getPdfInfo(item.arrayBuffer);
          doc = info.doc;
        }
        const thumbnailUrl = await renderPageThumbnail(doc, item.pageNumber);
        if (!cancelled) {
          setState({ status: 'ready', thumbnailUrl, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setState({
            status: 'error',
            thumbnailUrl: null,
            error: err?.message ?? 'サムネイルの生成に失敗しました',
          });
        }
      }
    }

    generate();
    return () => {
      cancelled = true;
    };
  }, [item.doc, item.arrayBuffer, item.pageNumber]);

  const { status, thumbnailUrl, error } = state;

  return (
    <div
      className={`page-preview-grid__item page-preview-grid__item--${status}`}
      data-status={status}
    >
      <div className="page-preview-grid__thumb">
        {status === 'ready' && thumbnailUrl && (
          <img
            src={thumbnailUrl}
            alt={`${item.fileName} ${item.pageNumber}ページ目`}
            className="page-preview-grid__image"
          />
        )}
        {status === 'loading' && (
          <div className="page-preview-grid__loading" role="status" aria-live="polite">
            読み込み中...
          </div>
        )}
        {status === 'error' && (
          <div className="page-preview-grid__error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="page-preview-grid__label">
        <span className="page-preview-grid__filename" title={item.fileName}>
          {item.fileName}
        </span>
        <span className="page-preview-grid__pagenumber">{item.pageNumber}ページ</span>
      </div>
    </div>
  );
}

export default function PagePreviewGrid({ pages = [], onReorder }) {
  const [draggedIndex, setDraggedIndex] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const draggable = typeof onReorder === 'function';

  if (!pages || pages.length === 0) {
    return (
      <div className="page-preview-grid page-preview-grid--empty">
        プレビューするページがありません。
      </div>
    );
  }

  const handleDragStart = (index) => (event) => {
    setDraggedIndex(index);
    event.dataTransfer.effectAllowed = 'move';
    // Firefox対策: dataTransferに何かセットしないとドラッグが開始されないブラウザがある
    event.dataTransfer.setData('text/plain', String(index));
  };

  const handleDragOver = (index) => (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (index !== dragOverIndex) {
      setDragOverIndex(index);
    }
  };

  const handleDragLeave = (index) => () => {
    setDragOverIndex((current) => (current === index ? null : current));
  };

  const handleDrop = (index) => (event) => {
    event.preventDefault();
    const fromIndex = draggedIndex ?? Number(event.dataTransfer.getData('text/plain'));
    setDraggedIndex(null);
    setDragOverIndex(null);
    if (Number.isNaN(fromIndex) || fromIndex === index) return;
    onReorder(fromIndex, index);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
    setDragOverIndex(null);
  };

  return (
    <div className="page-preview-grid">
      {pages.map((item, index) => (
        <div
          key={item.id}
          className={`page-preview-grid__cell${
            draggedIndex === index ? ' page-preview-grid__cell--dragging' : ''
          }${
            dragOverIndex === index && draggedIndex !== index
              ? ' page-preview-grid__cell--drag-over'
              : ''
          }`}
          draggable={draggable}
          onDragStart={draggable ? handleDragStart(index) : undefined}
          onDragOver={draggable ? handleDragOver(index) : undefined}
          onDragLeave={draggable ? handleDragLeave(index) : undefined}
          onDrop={draggable ? handleDrop(index) : undefined}
          onDragEnd={draggable ? handleDragEnd : undefined}
        >
          <PagePreviewItem item={item} />
        </div>
      ))}
    </div>
  );
}
