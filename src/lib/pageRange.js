/**
 * ページ範囲文字列（例: "1-3,5,8-10"）を解析するための純粋関数群。
 * DOMに依存しないため、Node環境（vitest等）で単体テストできる。
 *
 * 【他エージェントとのインターフェース】
 *   - `parsePageRange(rangeString, totalPages)` を呼び出すこと。
 *   - 戻り値は例外を投げない `{ pages, error }` 形式。
 *     成功時は `error === null` かつ `pages` が1始まりのページ番号配列。
 *     失敗時は `pages === null` かつ `error` に日本語のエラーメッセージが入る。
 *   - App.jsx / FileItem.jsx 側は `const { pages, error } = parsePageRange(str, total)`
 *     の形で呼び、`error` があればそのままUIに表示すればよい。
 *   - pdf-lib 側（pdfMerge.js）に渡す際は 1始まり → 0始まり への変換
 *     （`pages.map(p => p - 1)`）が必要な点に注意。
 */

/**
 * @typedef {Object} PageRangeResult
 * @property {number[] | null} pages - 解決済みのページ番号（1始まり）の配列。エラー時は null。
 * @property {string | null} error - 日本語のエラーメッセージ。成功時は null。
 */

/**
 * ページ範囲文字列を解析し、1始まりのページ番号の配列に変換する。
 *
 * 入力例:
 *   parsePageRange("1-3,5,8-10", 10) => { pages: [1,2,3,5,8,9,10], error: null }
 *   parsePageRange("", 5)            => { pages: [1,2,3,4,5], error: null }  // 空文字列は「全ページ」
 *   parsePageRange(undefined, 5)     => { pages: [1,2,3,4,5], error: null }  // 未指定も「全ページ」
 *   parsePageRange("3-1", 5)         => { pages: null, error: "範囲の開始が終了より大きくなっています: \"3-1\"" }
 *   parsePageRange("0", 5)           => { pages: null, error: "..." }        // 0以下は不正
 *   parsePageRange("6", 5)           => { pages: null, error: "..." }        // totalPagesを超える
 *   parsePageRange("abc", 5)         => { pages: null, error: "..." }        // 数字以外
 *
 * バリデーション内容:
 *   - 各カンマ区切り要素は "数字" または "数字-数字" のみ許可（前後の空白は許容）
 *   - 空要素（例: "1,,2" や末尾カンマ）はエラー
 *   - 数字以外の文字を含む要素はエラー
 *   - 0以下のページ番号はエラー
 *   - totalPages を超えるページ番号はエラー
 *   - 範囲指定で開始 > 終了 の場合はエラー
 *   - totalPages 自体が正の整数でない場合もエラー
 *
 * 重複や順序の入れ替え（例: "5,1-3"）はエラーにしない。
 * 呼び出し側が意図的にページの重複・並べ替えを指定したい場合を許容するため。
 *
 * この関数は例外を投げない。呼び出し側は必ず戻り値の `error` を確認すること。
 *
 * @param {string | null | undefined} rangeString - ページ範囲の指定文字列。
 * @param {number} totalPages - 対象PDFの総ページ数（1以上の整数）。
 * @returns {PageRangeResult}
 */
export function parsePageRange(rangeString, totalPages) {
  if (!Number.isInteger(totalPages) || totalPages <= 0) {
    return { pages: null, error: '総ページ数が不正です。' }
  }

  const trimmed = (rangeString ?? '').trim()
  if (trimmed === '') {
    return { pages: Array.from({ length: totalPages }, (_, i) => i + 1), error: null }
  }

  const parts = trimmed.split(',')
  const pages = []

  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (part === '') {
      return {
        pages: null,
        error: `ページ範囲の指定に空の項目があります: "${trimmed}"（例: "1-3,5,8-10"）`,
      }
    }

    const singleMatch = /^(\d+)$/.exec(part)
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part)

    if (singleMatch) {
      const n = Number(singleMatch[1])
      const err = validatePageNumber(n, totalPages, part)
      if (err) return { pages: null, error: err }
      pages.push(n)
    } else if (rangeMatch) {
      const start = Number(rangeMatch[1])
      const end = Number(rangeMatch[2])
      const errStart = validatePageNumber(start, totalPages, part)
      if (errStart) return { pages: null, error: errStart }
      const errEnd = validatePageNumber(end, totalPages, part)
      if (errEnd) return { pages: null, error: errEnd }
      if (start > end) {
        return {
          pages: null,
          error: `範囲の開始が終了より大きくなっています: "${part}"`,
        }
      }
      for (let n = start; n <= end; n++) {
        pages.push(n)
      }
    } else {
      return {
        pages: null,
        error: `ページ範囲の形式が正しくありません: "${part}"（例: "1-3,5,8-10"）`,
      }
    }
  }

  return { pages, error: null }
}

/**
 * 単一のページ番号を検証する内部ヘルパー。
 * @param {number} n
 * @param {number} totalPages
 * @param {string} context - エラーメッセージに含める元の文字列断片
 * @returns {string | null} エラーメッセージ。問題なければ null。
 */
function validatePageNumber(n, totalPages, context) {
  if (n <= 0) {
    return `ページ番号は1以上を指定してください: "${context}"`
  }
  if (n > totalPages) {
    return `ページ番号がこのPDFの総ページ数（${totalPages}）を超えています: "${context}"`
  }
  return null
}
