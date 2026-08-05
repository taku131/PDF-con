import { PDFDocument } from 'pdf-lib';

/**
 * 複数のPDFファイル（の元データ）を、指定された順序・指定されたページ範囲で
 * 1つのPDFに結合する。
 *
 * @param {Array<{ arrayBuffer: ArrayBuffer, pages: number[] }>} items
 *   結合したい順に並んだ配列。
 *   - arrayBuffer: 元PDFファイルの生バイト列
 *   - pages: そのファイルから抽出したいページ番号（1始まり）の配列。
 *            抽出順・重複・並び替えは呼び出し側（pageRange.js でパース済み）の
 *            指定通りにそのまま採用する。
 *   ※ ページの抽出はファイル単位でまとめて行うため、「ファイルAの1ページ目→
 *      ファイルBの1ページ目→ファイルAの2ページ目」のようなファイルをまたいだ
 *      インターリーブはサポートしない（items の並び＝ファイルの結合順、
 *      各要素の pages＝そのファイル内でのページ抽出順、という2段構成）。
 *
 * @returns {Promise<Uint8Array>} 結合後PDFのバイト列（PDFDocument#save() の結果）
 * @throws {Error} 引数不正、壊れたPDF、存在しないページ番号指定、保存失敗時に
 *                 分かりやすいメッセージ付きでthrowする（黙って握りつぶさない）
 */
export async function mergePdfs(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('結合するPDFファイルが指定されていません。');
  }

  const mergedDoc = await PDFDocument.create();
  let copiedAnyPage = false;

  for (let i = 0; i < items.length; i++) {
    const item = items[i] ?? {};
    const { arrayBuffer, pages } = item;
    const fileLabel = `${i + 1}番目のファイル`;

    if (!arrayBuffer) {
      throw new Error(`${fileLabel}のデータが空です。`);
    }

    if (!Array.isArray(pages) || pages.length === 0) {
      // 抽出対象ページが0件のファイルはスキップ（エラーにはしない＝
      // 「一時的に全ページ除外」というUI状態を許容するため）
      continue;
    }

    let srcDoc;
    try {
      srcDoc = await PDFDocument.load(arrayBuffer);
    } catch (err) {
      throw new Error(
        `${fileLabel}の読み込みに失敗しました（破損しているか非対応の形式の可能性があります）: ${err?.message ?? err}`
      );
    }

    const pageCount = srcDoc.getPageCount();
    const zeroBasedIndices = pages.map((p) => p - 1); // pdf-libのcopyPagesは0始まり

    for (const idx of zeroBasedIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= pageCount) {
        throw new Error(
          `${fileLabel}に存在しないページ番号(${idx + 1})が指定されました（全${pageCount}ページ）。`
        );
      }
    }

    let copiedPages;
    try {
      copiedPages = await mergedDoc.copyPages(srcDoc, zeroBasedIndices);
    } catch (err) {
      throw new Error(`${fileLabel}のページコピーに失敗しました: ${err?.message ?? err}`);
    }

    for (const page of copiedPages) {
      mergedDoc.addPage(page);
      copiedAnyPage = true;
    }
  }

  if (!copiedAnyPage) {
    throw new Error('結合対象のページが1つもありません。');
  }

  try {
    return await mergedDoc.save();
  } catch (err) {
    throw new Error(`結合後PDFの生成に失敗しました: ${err?.message ?? err}`);
  }
}

export default mergePdfs;
