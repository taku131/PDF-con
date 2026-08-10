import { PDFDict, PDFArray, PDFStream, PDFRef, PDFName } from 'pdf-lib';

/**
 * 複数の元PDFを結合すると、同じ画像・同じフォント・同じ内容のページが
 * 別々のオブジェクトとしてそれぞれ複製されることがある（同じテンプレートを
 * 元にした書類を何十件も結合する、といったケースで顕著）。この関数は
 * ストリームオブジェクト（画像・フォント埋め込み・ページ内容など）を
 * バイト内容のハッシュで比較し、完全に同一のものを1つの共有オブジェクトに
 * まとめて、重複していた側への参照を張り替える。
 *
 * なぜロスレスと言えるか:
 * 「バイト単位で完全一致」の場合のみ統合する（ハッシュにSHA-256を使うため
 * 衝突は現実的に無視できる）。同じ内容を指す参照が1本に集約されるだけで、
 * 見た目・画質には一切影響しない。
 *
 * なぜPDFDocument#save()単体では削減できないか:
 * pdf-libのcopyPages（結合処理内部で使用）は、コピー元ドキュメントが
 * 異なれば、たとえ内容が同じでも常に新しいオブジェクトとして複製する。
 * 重複排除は結合後にこの関数で明示的に行う必要がある。
 *
 * なぜForm XObject（Subtype=Form）を対象外にするか:
 * 画像・フォント埋め込みストリームは「バイト列が決まれば意味も一意に決まる」
 * （圧縮データやフォントプログラムはバイト列と1対1）。一方Form XObjectは
 * 自身の描画命令バイト列が同じでも、付随する/Resources・/BBoxが異なれば
 * 別の見た目になりうる（描画命令は"/Im0 Do"のようにローカルな資源名で
 * 資源を参照し、その名前が何を指すかはForm自身の/Resourcesが決めるため）。
 * バイト列だけの比較では安全に同一と判定できないため、Form XObjectだけは
 * 対象から除外する（ページ本体のコンテンツストリームは/Resourcesを自身の
 * 辞書に持たず、そのページの辞書側で解決されるためこの問題が起きない）。
 *
 * なぜこの関数はtrailerInfo（Root/Info/Encrypt）を直接は辿らないか:
 * この関数はmergePdfs()がPDFDocument.create()で作った直後のドキュメントに
 * のみ使う想定で、Root（Catalog）・Info（メタデータ辞書）はストリームでは
 * ないため重複排除の対象になりようがなく、Encryptも設定しない。汎用的な
 * 「任意のPDFの最適化ツール」としては不十分だが、このアプリの用途では
 * 該当するケースが発生しない。
 *
 * @param {import('pdf-lib').PDFDocument} doc 重複排除を行う対象のPDFDocument（in-placeで変更する）
 * @returns {Promise<{ streamCount: number, duplicatesRemoved: number }>}
 *   streamCount: 走査したストリームオブジェクトの総数
 *   duplicatesRemoved: 実際に削除できた重複オブジェクトの数
 */
export async function deduplicateStreams(doc) {
  const context = doc.context;

  // 1. 対象候補のストリームオブジェクトを集める（Form XObjectは対象外。
  // 理由は冒頭のJSDoc参照）。バイト長が違えば内容も違うのは自明なので、
  // まずバイト長でグループ化し、同じ長さが2件以上あるものだけハッシュ計算
  // することで、巨大PDFでの無駄なSHA-256計算を減らす。
  const FORM_SUBTYPE = PDFName.of('Form');
  const bySize = new Map(); // size -> [{ ref, contents }]
  let streamCount = 0;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    if (obj.dict?.lookup(PDFName.of('Subtype')) === FORM_SUBTYPE) continue;

    let contents;
    try {
      contents = obj.getContents();
    } catch {
      // getContents未実装のストリーム型（通常は発生しない）は対象外
      continue;
    }
    if (!contents || contents.length === 0) continue;

    streamCount++;
    if (!bySize.has(contents.length)) bySize.set(contents.length, []);
    bySize.get(contents.length).push({ ref, contents });
  }

  const groups = new Map(); // hash -> PDFRef[]
  for (const [, entries] of bySize) {
    if (entries.length < 2) continue; // 同じ長さが1件だけなら重複しようがない
    for (const { ref, contents } of entries) {
      const hash = await sha256Hex(contents);
      if (!groups.has(hash)) groups.set(hash, []);
      groups.get(hash).push(ref);
    }
  }

  // 2. 重複グループごとに代表(canonical)refを1つ選び、他のrefから
  // 代表refへの付け替えマップを作る。
  const refMap = new Map(); // "objNum genNum R" タグ -> canonical PDFRef
  const refsToDelete = [];
  for (const [, refs] of groups) {
    if (refs.length < 2) continue;
    const [canonical, ...duplicates] = refs;
    for (const dup of duplicates) {
      refMap.set(dup.tag, canonical);
      refsToDelete.push(dup);
    }
  }

  if (refMap.size === 0) {
    return { streamCount, duplicatesRemoved: 0 };
  }

  // 3. 全オブジェクト（辞書・配列・ストリームの辞書部分）を再帰的に走査し、
  // 重複側を指している参照を代表refに書き換える。
  const visited = new Set();
  remapObjectGraph(context, refMap, visited);

  // 4. 参照し直されて不要になった重複オブジェクトをcontextから削除する。
  // save()時にこれらは一切書き出されなくなるため、ここで初めてファイル
  // サイズが実際に小さくなる。
  for (const ref of refsToDelete) {
    context.delete(ref);
  }

  return { streamCount, duplicatesRemoved: refsToDelete.length };
}

/**
 * contextに含まれる全indirect objectを起点に、辞書・配列の中身を再帰的に
 * 辿ってPDFRefを見つけ、refMapに載っているものを代表refへ書き換える。
 *
 * @param {import('pdf-lib').PDFContext} context
 * @param {Map<string, import('pdf-lib').PDFRef>} refMap
 * @param {Set<object>} visited 同じ辞書/配列を二重に処理しないための訪問済み集合
 */
function remapObjectGraph(context, refMap, visited) {
  for (const [, obj] of context.enumerateIndirectObjects()) {
    remapValue(obj, refMap, visited);
  }
}

function remapValue(value, refMap, visited) {
  if (value instanceof PDFDict) {
    if (visited.has(value)) return;
    visited.add(value);
    for (const [key, entry] of value.entries()) {
      if (entry instanceof PDFRef) {
        const canonical = refMap.get(entry.tag);
        if (canonical) value.set(key, canonical);
      } else {
        remapValue(entry, refMap, visited);
      }
    }
    return;
  }

  if (value instanceof PDFArray) {
    if (visited.has(value)) return;
    visited.add(value);
    for (let i = 0; i < value.size(); i++) {
      const entry = value.get(i);
      if (entry instanceof PDFRef) {
        const canonical = refMap.get(entry.tag);
        if (canonical) value.set(i, canonical);
      } else {
        remapValue(entry, refMap, visited);
      }
    }
    return;
  }

  if (value instanceof PDFStream) {
    remapValue(value.dict, refMap, visited);
  }
  // PDFName/PDFNumber/PDFString/PDFBool/PDFNull等のプリミティブは何もしない
}

/**
 * ブラウザ標準のWeb Crypto API（crypto.subtle）でSHA-256ハッシュを計算する。
 * @param {Uint8Array} bytes
 * @returns {Promise<string>} 16進数文字列のハッシュ値
 */
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
