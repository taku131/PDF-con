import { PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFArray } from 'pdf-lib';

/**
 * 圧縮レベルの定義。
 * quality: canvas.toBlob() に渡すJPEG品質（0〜1）
 * maxDimension: この値を超える長辺を持つ画像は、アスペクト比を保ったまま縮小する（nullなら縮小しない）
 */
export const COMPRESSION_LEVELS = {
  low: { label: '低圧縮（画質優先）', quality: 0.8, maxDimension: null },
  medium: { label: '中圧縮（バランス）', quality: 0.6, maxDimension: 1600 },
  high: { label: '高圧縮（サイズ優先）', quality: 0.4, maxDimension: 1000 },
};

// 名前で直接判定できる「安全な」カラースペース（RGB/グレースケール系のみ）。
// DeviceCMYK・Indexed・Separation・DeviceNはここに含めず、常にスキップ対象とする。
const SAFE_COLOR_SPACE_NAMES = new Set([
  PDFName.of('DeviceRGB'),
  PDFName.of('DeviceGray'),
  PDFName.of('CalRGB'),
  PDFName.of('CalGray'),
]);

/**
 * 画像PDFオブジェクト（PDFRawStream）を1つずつ走査し、pdf-libの公開APIと
 * ブラウザ標準のCanvas/createImageBitmapだけでJPEG画像を再エンコードして
 * PDFを圧縮する。
 *
 * なぜJPEG(DCTDecode)画像のみを対象にするか:
 * PNG相当のFlate画像やSMask付き透過画像、CMYK/Indexed等の特殊カラースペースは、
 * canvas経由でデコード→再エンコードすると画質破壊・透過消失・色ズレが起きる
 * リスクが高く、pdf-libの公開APIだけでは安全に元の表現へ戻せる保証がないため、
 * 判定できないものは全てスキップして元のバイト列をそのまま保持する。
 *
 * なぜ縮小・再圧縮した場合のみ置き換えるか:
 * 既に十分小さいJPEGやノイズの多い画像を再エンコードすると、条件によっては
 * 元より大きくなることがある。「圧縮したのに結合後PDFが大きくなる」事態を
 * 避けるため、新バイト列が元より小さい場合のみ採用する。
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes - 圧縮対象PDFの生バイト列
 * @param {'low'|'medium'|'high'} levelKey - COMPRESSION_LEVELSのキー
 * @param {(progress: { processed: number, total: number }) => void} [onProgress]
 *   画像を1つ処理し終えるごとに呼ばれる進捗コールバック（省略可）
 * @returns {Promise<Uint8Array>} 圧縮後PDFのバイト列（PDFDocument#save()の結果）
 * @throws {Error} levelKeyが不正な場合、分かりやすいメッセージ付きでthrowする
 */
export async function compressPdf(pdfBytes, levelKey, onProgress) {
  const level = COMPRESSION_LEVELS[levelKey];
  if (!level) {
    throw new Error(
      `不明な圧縮レベルが指定されました: "${levelKey}"（有効な値: ${Object.keys(COMPRESSION_LEVELS).join(', ')}）`
    );
  }

  const doc = await PDFDocument.load(pdfBytes);
  const context = doc.context;

  // 1. まず候補（Subtype=Imageのraw stream）を洗い出す
  const imageCandidates = [];
  for (const [, obj] of context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;

    const subtype = obj.dict.lookup(PDFName.of('Subtype'));
    if (subtype !== PDFName.of('Image')) continue;

    imageCandidates.push(obj);
  }

  // 2. 安全にJPEG再圧縮できるものだけに絞り込む。
  // isCompressibleJpeg自体が壊れたPDF辞書などで例外を投げる可能性があるため、
  // 1画像の判定失敗が全体を止めないようここでもtry/catchする（対象外として扱う）。
  const targets = imageCandidates.filter((rawStream) => {
    try {
      return isCompressibleJpeg(rawStream.dict);
    } catch (err) {
      console.warn('画像の対象判定に失敗したため、元のまま保持します:', err);
      return false;
    }
  });
  const total = targets.length;
  let processed = 0;

  // 3. 対象画像を1つずつ順番に（直列に）処理する。並列化はメモリ負荷が高いため行わない。
  for (const rawStream of targets) {
    try {
      await compressImageStream(rawStream, level);
    } catch (err) {
      // 個々の画像の失敗は握りつぶし、元のまま次へ進む（全体を止めない）
      console.warn('画像の圧縮に失敗したため、元のまま保持します:', err);
    }
    processed += 1;
    onProgress?.({ processed, total });
  }

  return await doc.save();
}

/**
 * 画像ストリームのdictを見て、安全にJPEG再圧縮できる対象かどうかを判定する。
 * 少しでもリスクがある条件（下記コメント参照）に該当する場合はfalseを返し、
 * 呼び出し側は元のバイト列をそのまま保持する。
 *
 * @param {import('pdf-lib').PDFDict} dict
 * @returns {boolean}
 */
function isCompressibleJpeg(dict) {
  // Filter が単一の DCTDecode でない（配列で複数フィルタが連結されている場合も含む）
  const filter = dict.lookup(PDFName.of('Filter'));
  if (!isSingleDctDecodeFilter(filter)) return false;

  // SMask/Mask（透過情報）を持つ画像は対象外
  if (dict.has(PDFName.of('SMask'))) return false;
  if (dict.has(PDFName.of('Mask'))) return false;

  // ステンシルマスク（ImageMaskキーを持つ画像）は対象外。SMask/Maskと同様、
  // キーの存在自体で判定する（値がfalseの場合も含め、安全側に倒す）
  if (dict.has(PDFName.of('ImageMask'))) return false;

  // カラースペースが安全に判定できるもの以外は対象外
  if (!isSafeColorSpace(dict)) return false;

  // Decode配列が明示的に設定されている場合は対象外（既定と異なる解釈がされている可能性がある）
  if (dict.has(PDFName.of('Decode'))) return false;

  // BitsPerComponentが8以外は対象外
  const bpc = dict.lookup(PDFName.of('BitsPerComponent'));
  if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8) return false;

  return true;
}

/**
 * FilterがDCTDecode単体（PDFName、または要素数1でDCTDecodeのみのPDFArray）かどうかを判定する。
 * @param {import('pdf-lib').PDFObject | undefined} filter
 * @returns {boolean}
 */
function isSingleDctDecodeFilter(filter) {
  const DCT_DECODE = PDFName.of('DCTDecode');
  if (filter === DCT_DECODE) return true;
  if (filter instanceof PDFArray) {
    return filter.size() === 1 && filter.lookup(0) === DCT_DECODE;
  }
  return false;
}

/**
 * ColorSpaceが安全に再エンコード可能なものかどうかを判定する。
 * 安全と判定できるのは DeviceRGB/DeviceGray/CalRGB/CalGray（名前直接指定、または
 * それらを先頭要素とする配列形式）と、ICCBasedでNが1または3の場合のみ。
 * それ以外（DeviceCMYK、Indexed、Separation、DeviceN、判定不能なもの等）はfalseを返す。
 *
 * @param {import('pdf-lib').PDFDict} dict
 * @returns {boolean}
 */
function isSafeColorSpace(dict) {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs === undefined) return false;

  if (cs instanceof PDFName) {
    return SAFE_COLOR_SPACE_NAMES.has(cs);
  }

  if (cs instanceof PDFArray) {
    if (cs.size() === 0) return false;
    const head = cs.lookup(0);
    if (!(head instanceof PDFName)) return false;

    if (head === PDFName.of('ICCBased')) {
      if (cs.size() < 2) return false;
      const iccStream = cs.lookup(1);
      if (!iccStream || !iccStream.dict) return false;
      const n = iccStream.dict.lookup(PDFName.of('N'));
      return n instanceof PDFNumber && (n.asNumber() === 1 || n.asNumber() === 3);
    }

    return SAFE_COLOR_SPACE_NAMES.has(head);
  }

  return false;
}

/**
 * アスペクト比を保ったまま、長辺がmaxDimensionを超えないサイズを計算する。
 * maxDimensionがnull、または既に長辺がmaxDimension以下の場合は元のサイズを返す。
 *
 * @param {number} width
 * @param {number} height
 * @param {number | null} maxDimension
 * @returns {{ newWidth: number, newHeight: number }}
 */
function calculateTargetSize(width, height, maxDimension) {
  if (!maxDimension) {
    return { newWidth: width, newHeight: height };
  }

  const longSide = Math.max(width, height);
  if (longSide <= maxDimension) {
    return { newWidth: width, newHeight: height };
  }

  const scale = maxDimension / longSide;
  return {
    newWidth: Math.max(1, Math.round(width * scale)),
    newHeight: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * 1つの画像ストリームをデコード→（必要なら縮小）→JPEG再エンコードし、
 * 新しいバイト列が元より小さい場合のみdictとcontentsを書き換える。
 *
 * @param {import('pdf-lib').PDFRawStream} rawStream
 * @param {{ quality: number, maxDimension: number | null }} level
 */
async function compressImageStream(rawStream, level) {
  const originalBytes = rawStream.contents;
  const blob = new Blob([originalBytes], { type: 'image/jpeg' });

  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new Error(`JPEG画像のデコードに失敗しました: ${err?.message ?? err}`);
  }

  try {
    const { newWidth, newHeight } = calculateTargetSize(
      bitmap.width,
      bitmap.height,
      level.maxDimension
    );

    const canvas = document.createElement('canvas');
    canvas.width = newWidth;
    canvas.height = newHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, newWidth, newHeight);

    const newBlob = await new Promise((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', level.quality);
    });
    if (!newBlob) {
      throw new Error('再エンコードしたJPEGの生成に失敗しました。');
    }

    const newArrayBuffer = await newBlob.arrayBuffer();
    const newBytes = new Uint8Array(newArrayBuffer);

    if (newBytes.length < originalBytes.length) {
      const dict = rawStream.dict;
      rawStream.contents = newBytes;
      dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
      dict.delete(PDFName.of('DecodeParms'));
      dict.delete(PDFName.of('Decode'));
      dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
      dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
      dict.set(PDFName.of('Width'), PDFNumber.of(newWidth));
      dict.set(PDFName.of('Height'), PDFNumber.of(newHeight));
      // Lengthは触らない。pdf-libのdoc.save()実行時に自動再計算されるため。
    }
    // newBytesが元以上のサイズの場合は何もせず、元のcontents/dictをそのまま保持する。
  } finally {
    bitmap.close();
  }
}
