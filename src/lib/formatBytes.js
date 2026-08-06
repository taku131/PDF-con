/**
 * バイト数を人間が読みやすい文字列に変換するユーティリティ。
 * 1024進数（KB = 1024 B, MB = 1024 KB, ...）を用いる。
 */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
const BASE = 1024;

/**
 * バイト数を "12.3 MB" のような人間が読みやすい文字列に変換する。
 *
 * 例:
 *   formatFileSize(0)         => "0 B"
 *   formatFileSize(512)       => "512 B"
 *   formatFileSize(870000)    => "849.6 KB"
 *   formatFileSize(12900000)  => "12.3 MB"
 *
 * @param {number} bytes - バイト数（0以上を想定。不正な値は "0 B" として扱う）
 * @returns {string} 人間が読みやすい文字列
 */
export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }

  if (bytes < BASE) {
    return `${Math.round(bytes)} B`;
  }

  // 単位配列の範囲を超えないようにクランプする（想定外の巨大な値でも壊れないため）
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(BASE)),
    UNITS.length - 1
  );

  const value = bytes / BASE ** exponent;
  // 小数点1桁に丸める（12.34 -> 12.3）
  const rounded = Math.round(value * 10) / 10;

  return `${rounded} ${UNITS[exponent]}`;
}
