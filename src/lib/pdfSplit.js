import { PDFDocument } from 'pdf-lib';
import { parsePageRange } from './pageRange';

/**
 * 1つのPDFを指定した方法で複数のPDFに分割する。
 *
 * 【他エージェントとのインターフェース】
 *   - `splitPdf(pdfBytes, mode, options, onProgress)` を呼び出すこと。
 *   - 戻り値は `{ name, bytes, pageNumbers }` の配列（分割後ファイルの順）。
 *   - 引数不正・PDF読み込み失敗・ページ範囲不正時は例外を投げる
 *     （pageRange.js の parsePageRange とは異なり、この関数はthrowする）。
 *
 * @param {Uint8Array | ArrayBuffer} pdfBytes - 分割対象PDFの生バイト列。
 * @param {'range' | 'interval' | 'each'} mode - 分割方法。
 *   - 'range': options = { segments: string[] }
 *       セミコロン区切りで事前分割済みのページ範囲文字列配列。
 *       各要素は parsePageRange と同じ書式（例: "1-3,5,8-10"）。
 *       セグメント1つが出力PDF1ファイルに対応する。
 *   - 'interval': options = { pageSize: number }
 *       先頭から pageSize ページずつ区切って分割する。端数はそのページ数のまま出力する。
 *   - 'each': options = {}
 *       全ページを1ページ1ファイルに分割する。
 * @param {(progress: { processed: number, total: number }) => void} [onProgress]
 *   1ファイル分の分割が完了するごとに呼ばれるコールバック（省略可）。
 * @returns {Promise<Array<{ name: string, bytes: Uint8Array, pageNumbers: number[] }>>}
 *   - name: 拡張子込みのファイル名。複数ページなら "pages_開始-終了.pdf"、
 *           単一ページなら "page_番号.pdf"（"pages_7-7.pdf" のような表記は使わない）。
 *   - bytes: そのグループのページだけを含む新規PDFのバイト列。
 *   - pageNumbers: そのファイルに含まれる元のページ番号（1始まり）の配列。
 * @throws {Error} pdfBytesが空、PDF読み込み失敗、modeが不正、
 *                  各モードのoptionsが不正な場合に分かりやすいメッセージ付きでthrowする。
 */
export async function splitPdf(pdfBytes, mode, options, onProgress) {
  if (!pdfBytes || pdfBytes.byteLength === 0) {
    throw new Error('分割対象のPDFデータが空です。');
  }

  let srcDoc;
  try {
    srcDoc = await PDFDocument.load(pdfBytes);
  } catch (err) {
    throw new Error(
      `PDFの読み込みに失敗しました（破損しているか非対応の形式の可能性があります）: ${err?.message ?? err}`
    );
  }

  const totalPages = srcDoc.getPageCount();
  if (totalPages === 0) {
    throw new Error('分割対象のPDFにページがありません。');
  }

  const groups = buildGroups(mode, options, totalPages);

  const total = groups.length;
  const results = [];
  let processed = 0;

  for (const pageNumbers of groups) {
    const zeroBasedIndices = pageNumbers.map((p) => p - 1);

    const outDoc = await PDFDocument.create();

    let copiedPages;
    try {
      copiedPages = await outDoc.copyPages(srcDoc, zeroBasedIndices);
    } catch (err) {
      throw new Error(
        `ページのコピーに失敗しました（対象ページ: ${pageNumbers.join(',')}）: ${err?.message ?? err}`
      );
    }
    for (const page of copiedPages) {
      outDoc.addPage(page);
    }

    let bytes;
    try {
      bytes = await outDoc.save();
    } catch (err) {
      throw new Error(`分割後PDFの生成に失敗しました: ${err?.message ?? err}`);
    }

    results.push({ name: buildFileName(pageNumbers), bytes, pageNumbers });

    processed += 1;
    if (typeof onProgress === 'function') {
      onProgress({ processed, total });
    }
  }

  return results;
}

/**
 * mode/options から「出力ファイルごとのページ番号（1始まり）配列」のリストを作る内部ヘルパー。
 * @param {'range' | 'interval' | 'each'} mode
 * @param {Object} options
 * @param {number} totalPages
 * @returns {number[][]}
 */
function buildGroups(mode, options, totalPages) {
  if (mode === 'range') {
    const segments = options?.segments;
    if (!Array.isArray(segments) || segments.length === 0) {
      throw new Error('分割するページ範囲が1つも指定されていません。');
    }

    return segments.map((segment, i) => {
      const { pages, error } = parsePageRange(segment, totalPages);
      if (error) {
        throw new Error(`セグメント${i + 1}（"${segment}"）: ${error}`);
      }
      return pages;
    });
  }

  if (mode === 'interval') {
    const pageSize = options?.pageSize;
    if (!Number.isInteger(pageSize) || pageSize <= 0) {
      throw new Error('分割するページ数（pageSize）は正の整数で指定してください。');
    }

    const groups = [];
    for (let start = 1; start <= totalPages; start += pageSize) {
      const end = Math.min(start + pageSize - 1, totalPages);
      const pages = [];
      for (let p = start; p <= end; p++) pages.push(p);
      groups.push(pages);
    }
    return groups;
  }

  if (mode === 'each') {
    const groups = [];
    for (let p = 1; p <= totalPages; p++) groups.push([p]);
    return groups;
  }

  throw new Error(`不正な分割モードが指定されました: "${mode}"（'range' | 'interval' | 'each' のいずれかを指定してください）`);
}

/**
 * ページ番号配列から出力ファイル名を組み立てる内部ヘルパー。
 * 単一ページなら "page_番号.pdf"。複数ページで、かつ昇順の連続した
 * ページ番号（例: [3,4,5]）なら "pages_開始-終了.pdf"（このグループに
 * 実際に含まれるページと名前が一致する）。range指定で非連続・順不同な
 * セグメント（例: "5,1-3" → [5,1,2,3]）が来た場合、min-maxで名付けると
 * 実際には含まれないページまで含むように誤解されるため、その場合は
 * 実際のページ番号を全て列挙した名前にする。
 * @param {number[]} pageNumbers
 * @returns {string}
 */
function buildFileName(pageNumbers) {
  if (pageNumbers.length === 1) {
    return `page_${pageNumbers[0]}.pdf`;
  }

  const isContiguousAscending = pageNumbers.every(
    (p, i) => i === 0 || p === pageNumbers[i - 1] + 1
  );
  if (isContiguousAscending) {
    return `pages_${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]}.pdf`;
  }

  return `pages_${pageNumbers.join('_')}.pdf`;
}

export default splitPdf;
