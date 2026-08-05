import { useEffect, useState } from 'react';
import { getPdfInfo, renderPageThumbnail } from '../lib/pdfThumbnail';

/**
 * 結合前プレビュー用のグリッド表示コンポーネント。
 *
 * 【設計判断】サムネイル生成（pdfThumbnail.js の呼び出し）はこのコンポーネント
 * 内部の useEffect で行う方式にした。
 * 理由: src/App.jsx（担当3の成果物）を確認したところ、PagePreviewGrid には
 * `{ id, fileId, fileName, pageNumber, doc, arrayBuffer }` という
 * “未描画のページ情報” がそのまま渡ってくる設計になっていた
 * （サムネイル生成済みの thumbnailUrl は渡ってこない）。
 * このインターフェースに合わせ、doc（なければ arrayBuffer から取得）と
 * pageNumber を受け取り、コンポーネント内で renderPageThumbnail を呼んで
 * 1ページずつ遅延描画する設計にした。
 *
 * 【propsの形】
 * pages: Array<{
 *   id?: string,               // 一意キー。省略時は `${fileId}-${pageNumber}-${index}` で代用
 *   fileId: string,            // どのファイル由来か
 *   fileName: string,          // 表示用ファイル名
 *   pageNumber: number,        // そのファイル内での1始まりページ番号
 *   doc?: PDFDocumentProxy,    // pdfThumbnail.getPdfInfo() が返す doc（あれば優先して使う）
 *   arrayBuffer?: ArrayBuffer, // doc が無い場合、これから getPdfInfo() で doc を取得する
 * }>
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

export default function PagePreviewGrid({ pages = [] }) {
  if (!pages || pages.length === 0) {
    return (
      <div className="page-preview-grid page-preview-grid--empty">
        プレビューするページがありません。
      </div>
    );
  }

  return (
    <div className="page-preview-grid">
      {pages.map((item, index) => {
        const key = item.id ?? `${item.fileId}-${item.pageNumber}-${index}`;
        return <PagePreviewItem key={key} item={item} />;
      })}
    </div>
  );
}
