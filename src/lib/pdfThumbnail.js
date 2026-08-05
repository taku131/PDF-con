import * as pdfjsLib from 'pdfjs-dist';

// pdfjs-dist の Worker はCDNから取得せず、ローカルに同梱したファイルを使う。
// public/pdf.worker.min.js は scripts/copy-pdf-worker.mjs が
// node_modules/pdfjs-dist/build/ (または legacy/build/) からコピーして配置する
// （実行方法・組み込み方は本ファイル末尾のコメント、および報告を参照）。
pdfjsLib.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf.worker.min.js`;

/**
 * PDFのページ数と PDFDocumentProxy を取得する。
 * サムネイル描画（renderPageThumbnail）はこの doc を使い回してページ単位で行う。
 *
 * @param {ArrayBuffer} arrayBuffer
 * @returns {Promise<{ pageCount: number, doc: import('pdfjs-dist').PDFDocumentProxy }>}
 * @throws {Error} 破損PDF等、読み込みに失敗した場合はそのままthrowする
 */
export async function getPdfInfo(arrayBuffer) {
  // pdfjs-dist は getDocument に渡した ArrayBuffer をWorkerへtransferし、
  // 呼び出し元のバッファをdetach（使用不能化）する。同じarrayBufferを
  // pdf-lib側（結合処理）でも再利用するため、必ずコピーを渡す。
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer.slice(0) });
  const doc = await loadingTask.promise;
  return { pageCount: doc.numPages, doc };
}

/**
 * 指定ページをcanvasにレンダリングし、PNGのdata URLを返す。
 * 1ページずつ呼び出せるので、呼び出し側（App.jsx / PagePreviewGrid.jsx）で
 * 遅延描画・段階的な表示更新がしやすい。
 *
 * @param {import('pdfjs-dist').PDFDocumentProxy} doc getPdfInfo() で取得したdoc
 * @param {number} pageNumber 1始まりのページ番号
 * @param {number} [scale=0.3] サムネイル用の縮小スケール（1が原寸）
 * @returns {Promise<string>} data:image/png;base64,... 形式のdata URL
 * @throws {Error} 存在しないページ番号やレンダリング失敗時はそのままthrowする
 */
export async function renderPageThumbnail(doc, pageNumber, scale = 0.3) {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = canvas.getContext('2d');

  const renderTask = page.render({ canvasContext: context, viewport });
  await renderTask.promise;

  return canvas.toDataURL('image/png');
}

/**
 * アップロード時のPDF正当性チェック用。
 * 例外を外に投げず、必ず結果オブジェクトを返す（担当1のアップロード処理から
 * awaitするだけで使える設計）。
 *
 * @param {File} file
 * @returns {Promise<{ ok: boolean, pageCount?: number, error?: string }>}
 */
export async function validatePdfFile(file) {
  if (!file) {
    return { ok: false, error: 'ファイルが指定されていません。' };
  }

  const looksLikePdf =
    file.type === 'application/pdf' || file.name?.toLowerCase().endsWith('.pdf');
  if (!looksLikePdf) {
    return { ok: false, error: 'PDFファイルではありません。' };
  }

  let doc;
  try {
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
    doc = await loadingTask.promise;

    const pageCount = doc.numPages;
    if (!pageCount || pageCount < 1) {
      return { ok: false, error: 'ページが存在しないPDFです。' };
    }

    return { ok: true, pageCount };
  } catch (err) {
    return {
      ok: false,
      error: `PDFの読み込みに失敗しました（破損しているか非対応の形式の可能性があります）: ${
        err?.message ?? err
      }`,
    };
  } finally {
    // validatePdfFile は使い捨てのdocなので後始末しておく
    // （getPdfInfoで取得したdocは呼び出し側が使い終わったタイミングでdestroyする）
    try {
      await doc?.destroy();
    } catch {
      /* noop */
    }
  }
}

/*
 * --- Workerのローカル配置について ---
 * pdfjs-dist は PDF解析処理をWeb Workerで実行する。デフォルトではWorkerの
 * スクリプトURLをCDN(unpkg等)から取得しようとするため、プライバシー要件
 * （ファイルを外部送信しない）を満たすには workerSrc をローカルパスに
 * 差し替える必要がある。
 *
 * 手順:
 *   1. `npm install` 後、scripts/copy-pdf-worker.mjs を実行する
 *      （node scripts/copy-pdf-worker.mjs）。
 *      node_modules/pdfjs-dist/build/pdf.worker.min.{mjs,js} を
 *      public/pdf.worker.min.js としてコピーする。
 *   2. 上記 GlobalWorkerOptions.workerSrc = '/pdf.worker.min.js' により、
 *      Viteの開発サーバー・ビルド後の静的配信のどちらでも
 *      public/pdf.worker.min.js がルート直下から配信されるため、
 *      追加設定なしにローカルのWorkerが使われる。
 *   3. package.json に "postinstall": "node scripts/copy-pdf-worker.mjs"
 *      を追加しておくと、npm install のたびに自動でコピーされる
 *      （package.json は担当1/統合側の管理ファイルのため、このリポジトリでは
 *      未追記。統合時に追加することを推奨）。
 */
