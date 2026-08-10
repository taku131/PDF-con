import { PDFDocument } from 'pdf-lib';
import { deduplicateStreams } from './pdfDedupe';

/**
 * 複数のPDFファイルから、指定された「フラットなページ順序」で1つのPDFに結合する。
 * ファイルをまたいだページの入れ替え（インターリーブ）に対応するため、
 * ファイル単位ではなく「1ページごと」のエントリを結合したい順にそのまま並べて渡す。
 *
 * @param {Array<{ sourceId: string, arrayBuffer: ArrayBuffer, pageNumber: number }>} flatPages
 *   結合したい順に並んだページのリスト。
 *   - sourceId: 元ファイルを識別するID（同じファイルなら同じsourceIdを渡すこと。
 *               同じsourceIdのエントリは同じarrayBufferを持つ前提）
 *   - arrayBuffer: 元PDFファイルの生バイト列
 *   - pageNumber: そのファイル内でのページ番号（1始まり）。重複・任意の並び順を許容する。
 *
 * @returns {Promise<Uint8Array>} 結合後PDFのバイト列（PDFDocument#save() の結果）
 * @throws {Error} 引数不正、壊れたPDF、存在しないページ番号指定、保存失敗時に
 *                 分かりやすいメッセージ付きでthrowする（黙って握りつぶさない）
 */
export async function mergePdfs(flatPages) {
  if (!Array.isArray(flatPages) || flatPages.length === 0) {
    throw new Error('結合するページが指定されていません。');
  }

  // sourceIdごとに、リクエストされたページ番号を出現順のまま集約する。
  // （同じsourceDocは1回だけload・copyPagesし、結果をFIFOキューとして
  //  最終的なflatPagesの順序どおりにaddPageで消費する）
  const sourceOrder = [];
  const sourceRequests = new Map(); // sourceId -> { arrayBuffer, pageNumbers: number[] }

  for (const item of flatPages) {
    const { sourceId, arrayBuffer, pageNumber } = item ?? {};
    if (!sourceId) {
      throw new Error('ページの参照元ファイルを特定できませんでした。');
    }
    if (!arrayBuffer) {
      throw new Error(`ファイル(${sourceId})のデータが空です。`);
    }
    if (!sourceRequests.has(sourceId)) {
      sourceRequests.set(sourceId, { arrayBuffer, pageNumbers: [] });
      sourceOrder.push(sourceId);
    }
    sourceRequests.get(sourceId).pageNumbers.push(pageNumber);
  }

  const mergedDoc = await PDFDocument.create();
  const copiedQueues = new Map(); // sourceId -> コピー済みPDFPage[]（pageNumbersと同じ順序）

  for (const sourceId of sourceOrder) {
    const { arrayBuffer, pageNumbers } = sourceRequests.get(sourceId);

    let srcDoc;
    try {
      srcDoc = await PDFDocument.load(arrayBuffer);
    } catch (err) {
      throw new Error(
        `ファイル(${sourceId})の読み込みに失敗しました（破損しているか非対応の形式の可能性があります）: ${err?.message ?? err}`
      );
    }

    const pageCount = srcDoc.getPageCount();
    const zeroBasedIndices = pageNumbers.map((p) => p - 1); // pdf-libのcopyPagesは0始まり

    for (const idx of zeroBasedIndices) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= pageCount) {
        throw new Error(
          `ファイル(${sourceId})に存在しないページ番号(${idx + 1})が指定されました（全${pageCount}ページ）。`
        );
      }
    }

    try {
      copiedQueues.set(sourceId, await mergedDoc.copyPages(srcDoc, zeroBasedIndices));
    } catch (err) {
      throw new Error(`ファイル(${sourceId})のページコピーに失敗しました: ${err?.message ?? err}`);
    }
  }

  // 元のflatPagesの並び（ファイルをまたいだ任意の順序）どおりにaddPageする。
  // 同じsourceIdのページは、コピー時と同じ順序でキューから1つずつ取り出す。
  const cursors = new Map();
  let addedAnyPage = false;
  for (const item of flatPages) {
    const { sourceId } = item;
    const queue = copiedQueues.get(sourceId);
    const cursor = cursors.get(sourceId) ?? 0;
    mergedDoc.addPage(queue[cursor]);
    cursors.set(sourceId, cursor + 1);
    addedAnyPage = true;
  }

  if (!addedAnyPage) {
    throw new Error('結合対象のページが1つもありません。');
  }

  // 同じ画像・フォント・ページ内容を持つ元ファイルを何件も結合すると、
  // copyPagesが毎回別オブジェクトとして複製するため、バイト単位で同一の
  // データが何重にも重複することがある。保存前に重複排除しておくことで、
  // 画質を一切落とさずにファイルサイズを縮小する（デフォルトの結合でも
  // 常に有効。失敗しても結合自体は継続できるようフォールバックする）。
  try {
    await deduplicateStreams(mergedDoc);
  } catch (err) {
    console.warn('重複データの削除に失敗しましたが、結合は継続します:', err);
  }

  try {
    return await mergedDoc.save();
  } catch (err) {
    throw new Error(`結合後PDFの生成に失敗しました: ${err?.message ?? err}`);
  }
}

export default mergePdfs;
