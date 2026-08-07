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

// 名前で直接コンポーネント数がわかる「安全な」カラースペース。
// DeviceGray/DeviceRGBのみを対象とする。CalGray/CalRGB/ICCBasedはWhitePoint・
// Gamma・ICCプロファイル等の変換をcanvas側で再現できず色がわずかにずれる
// リスクがあるため、あえて対象に含めない（DeviceCMYK・Indexed・Separation・
// DeviceNは元々ピクセル値の解釈を誤ると色が壊れるリスクが高く対象外）。
const SAFE_COLOR_SPACE_COMPONENTS = new Map([
  [PDFName.of('DeviceGray'), 1],
  [PDFName.of('DeviceRGB'), 3],
]);

// FlateDecodeの生ビットマップとして安全にデコードできる最大ピクセル数。
// 壊れた/悪意あるPDFで極端に大きいWidth/Heightが指定された場合に、
// 巨大なImageData確保でタブがフリーズ・クラッシュするのを防ぐガード。
const MAX_FLATE_PIXEL_COUNT = 40_000_000; // 例: 8000x5000相当

/**
 * 画像PDFオブジェクト（PDFRawStream）を1つずつ走査し、pdf-libの公開APIと
 * ブラウザ標準のCanvas/createImageBitmap/DecompressionStreamだけで画像を
 * 再エンコードしてPDFを圧縮する。
 *
 * なぜDCTDecode(JPEG)とFlateDecode(生ビットマップ)のみを対象にするか:
 * 実際のユーザーファイルを解析したところ、埋め込み画像の大半はこの2種類の
 * Filterで、ColorSpaceもDeviceRGB/DeviceGray中心だった。CCITTFax・JPX・
 * Indexed/Separation/DeviceN等の特殊な表現は、canvas経由での再現性が
 * 保証できずデコード結果が壊れるリスクが高いため、判定できないものは
 * 全てスキップして元のバイト列をそのまま保持する。
 *
 * なぜSMask（ソフトマスク）付きの「本体」画像を対象に含めるか:
 * PDFのSMaskは「本体画像のRGB/Gray値」と「マスク画像のアルファ値」が
 * 完全に別オブジェクトとして保持される仕組みで、本体側の色は
 * 事前乗算されない（PDF仕様上、色とアルファは独立）。そのため本体画像の
 * 画素値だけを再エンコードしてもSMaskとの対応関係は壊れない
 * （SMaskはPDF仕様上、本体画像と異なる解像度でも構わずレンダラ側で
 * 引き伸ばして解釈されるため、本体だけを縮小してもよい）。
 *
 * なぜSMask画像「自身」は対象から除外するか（本体とは扱いを分ける理由）:
 * SMask画像自体はアルファ値そのものであり、ロッシー圧縮すると半透明境界に
 * にじみが出やすく、視覚的な劣化が目立ちやすい。また /Matte エントリを
 * 持つSMaskは、本体画像の色がマット色との事前乗算を前提にしている
 * （un-premultiply時にalphaが小さい領域で誤差が増幅されうる）。そのため、
 * 列挙した画像のうち他画像から /SMask として参照されているものは、事前に
 * 洗い出して常に対象外にする（本体側もMatte付きSMaskを参照している場合は
 * 対象外にする）。
 *
 * 一方 /Mask（ステンシルマスクや色域マスク）は「特定の画素値そのもの」を
 * 透過条件として使う仕組みで、ロッシー再圧縮で画素値が変わると透過が
 * 破綻しうるため、引き続き対象外とする。
 *
 * なぜ縮小・再圧縮した場合のみ置き換えるか:
 * 既に十分小さい画像やノイズの多い画像を再エンコードすると、条件によっては
 * 元より大きくなることがある。「圧縮したのに結合後PDFが大きくなる」事態を
 * 避けるため、新バイト列が元より小さい場合のみ採用する。
 *
 * なぜ統計情報（stats）を返すか:
 * 「圧縮してもほとんどサイズが減らない」PDFは、大抵の場合大半の画像が
 * スキップ条件に該当していて、実質何も再エンコードされていない。UI側で
 * 「何件中何件を圧縮できたか、何が理由でスキップされたか」を表示できる
 * ようにし、原因をその場で切り分けられるようにする。
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes - 圧縮対象PDFの生バイト列
 * @param {'low'|'medium'|'high'} levelKey - COMPRESSION_LEVELSのキー
 * @param {(progress: { processed: number, total: number }) => void} [onProgress]
 *   画像を1つ処理し終えるごとに呼ばれる進捗コールバック（省略可）
 * @returns {Promise<{ bytes: Uint8Array, stats: CompressionStats }>}
 *   bytes: 圧縮後PDFのバイト列（PDFDocument#save()の結果）
 *   stats: 対象画像数・実際に圧縮できた数・スキップ理由の内訳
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

  // 2. SMaskとして他の画像から参照されているものを事前に洗い出す。
  // これらは（本体側の画素値とは独立とはいえ）アルファ値そのものであり
  // ロッシー圧縮での劣化が視覚的に目立ちやすいため、常に対象外にする
  // （このファイル冒頭のJSDoc参照）。あわせて、Matte付きSMaskを参照している
  // 本体画像も対象外にする（事前乗算の誤差増幅を避けるため）。
  const smaskTargets = new Set();
  const matteSmaskTargets = new Set();
  for (const rawStream of imageCandidates) {
    if (!rawStream.dict.has(PDFName.of('SMask'))) continue;
    const maskObj = rawStream.dict.lookup(PDFName.of('SMask'));
    if (!maskObj) continue;
    smaskTargets.add(maskObj);
    if (maskObj.dict?.has(PDFName.of('Matte'))) {
      matteSmaskTargets.add(rawStream);
    }
  }

  // 3. 安全に再圧縮できるものだけに絞り込み、スキップ理由も集計する。
  // classifyImage自体が壊れたPDF辞書などで例外を投げる可能性があるため、
  // 1画像の判定失敗が全体を止めないようここでもtry/catchする（対象外として扱う）。
  const skipCounts = {
    unsupportedFilter: 0,
    hasMask: 0,
    isSoftMask: 0,
    unsafeColorSpace: 0,
    customDecode: 0,
    unsupportedBitDepth: 0,
    invalidDimensions: 0,
    other: 0,
  };
  const targets = [];
  for (const rawStream of imageCandidates) {
    let classification;
    if (smaskTargets.has(rawStream)) {
      classification = { reason: 'isSoftMask' };
    } else if (matteSmaskTargets.has(rawStream)) {
      classification = { reason: 'hasMask' };
    } else {
      try {
        classification = classifyImage(rawStream.dict);
      } catch (err) {
        console.warn('画像の対象判定に失敗したため、元のまま保持します:', err);
        classification = { reason: 'other' };
      }
    }
    if (classification.reason === 'ok') {
      targets.push({ rawStream, classification });
    } else {
      skipCounts[classification.reason] = (skipCounts[classification.reason] ?? 0) + 1;
    }
  }
  const total = targets.length;
  let processed = 0;
  let replacedCount = 0;

  // 3. 対象画像を1つずつ順番に（直列に）処理する。並列化はメモリ負荷が高いため行わない。
  for (const { rawStream, classification } of targets) {
    try {
      const replaced = await compressImageStream(rawStream, level, classification);
      if (replaced) replacedCount += 1;
    } catch (err) {
      // 個々の画像の失敗は握りつぶし、元のまま次へ進む（全体を止めない）
      console.warn('画像の圧縮に失敗したため、元のまま保持します:', err);
    }
    processed += 1;
    onProgress?.({ processed, total });
  }

  const bytes = await doc.save();
  return {
    bytes,
    stats: {
      totalImages: imageCandidates.length,
      eligibleImages: targets.length,
      replacedImages: replacedCount,
      skipCounts,
    },
  };
}

/**
 * 画像ストリームのdictを見て、安全に再圧縮できる対象かどうかを判定する。
 * 少しでもリスクがある条件に該当する場合は、対象外にした理由を含むオブジェクトを
 * 返す（呼び出し側はその画像の元のバイト列をそのまま保持する）。
 * 対象として問題なければ reason:'ok' と、デコードに必要な情報
 * （decodeKind・componentCount・width・height）を返す。
 *
 * @param {import('pdf-lib').PDFDict} dict
 * @returns {{
 *   reason: 'ok'|'unsupportedFilter'|'hasMask'|'isSoftMask'|'unsafeColorSpace'|'customDecode'|'unsupportedBitDepth'|'invalidDimensions',
 *   decodeKind?: 'dct'|'flate',
 *   componentCount?: number,
 *   width?: number,
 *   height?: number,
 * }}
 */
function classifyImage(dict) {
  // Filterが単一のDCTDecodeまたはFlateDecode以外（複数フィルタ連結・CCITT・JPX等）は対象外
  const filter = dict.lookup(PDFName.of('Filter'));
  const decodeKind = getDecodeKind(filter);
  if (!decodeKind) return { reason: 'unsupportedFilter' };

  // Mask（ステンシル/色域マスク）・ImageMask（1bitステンシル画像）を持つ画像は対象外。
  // これらは画素値そのものが透過条件になるため、ロッシー再圧縮で値がずれると
  // 透過表現が壊れうる。SMaskを参照する本体画像自体は対象外にしない
  // （このファイル冒頭のJSDoc参照。SMask画像自身・Matte付きSMaskを参照する本体は
  // compressPdf側の事前パスで対象外にする）。
  if (dict.has(PDFName.of('Mask'))) return { reason: 'hasMask' };
  if (dict.has(PDFName.of('ImageMask'))) return { reason: 'hasMask' };

  // FlateDecodeの場合、DecodeParms（Predictor等）が付いていると、展開結果が
  // 生のRGB/Gray画素値ではなくPNG/TIFF予測フィルタ適用後の行データになる。
  // 予測フィルタの解除は実装しておらず、そのまま画素として解釈すると画像が
  // 壊れるため、DecodeParmsが存在する場合は対象外にする
  // （DCTDecodeにDecodeParmsが付くことは通常ないが、念のため同様に扱う）。
  if (dict.has(PDFName.of('DecodeParms')) || dict.has(PDFName.of('DP'))) {
    return { reason: 'unsupportedFilter' };
  }

  // カラースペースが安全に判定できるもの以外は対象外
  const componentCount = getColorSpaceComponents(dict);
  if (componentCount === null) return { reason: 'unsafeColorSpace' };

  // Decode配列が明示的に設定されている場合は対象外（既定と異なる解釈がされている可能性がある）
  if (dict.has(PDFName.of('Decode'))) return { reason: 'customDecode' };

  // BitsPerComponentが8以外は対象外
  const bpc = dict.lookup(PDFName.of('BitsPerComponent'));
  if (!(bpc instanceof PDFNumber) || bpc.asNumber() !== 8) return { reason: 'unsupportedBitDepth' };

  // FlateDecodeの生ビットマットを正しく読み解くにはWidth/Heightが必須
  // （DCTDecodeはJPEGヘッダ自身が寸法を持つのでcreateImageBitmap側で取得できるが、
  // 事前チェックとして両方式とも妥当な寸法かどうかはここで検証しておく）。
  const width = dict.lookup(PDFName.of('Width'));
  const height = dict.lookup(PDFName.of('Height'));
  const widthNum = width instanceof PDFNumber ? width.asNumber() : NaN;
  const heightNum = height instanceof PDFNumber ? height.asNumber() : NaN;
  if (!Number.isInteger(widthNum) || !Number.isInteger(heightNum) || widthNum <= 0 || heightNum <= 0) {
    return { reason: 'invalidDimensions' };
  }

  // 壊れた/悪意あるPDFで極端に大きい寸法が指定された場合のフリーズ・クラッシュ防止
  if (widthNum * heightNum > MAX_FLATE_PIXEL_COUNT) {
    return { reason: 'invalidDimensions' };
  }

  return { reason: 'ok', decodeKind, componentCount, width: widthNum, height: heightNum };
}

/**
 * FilterがDCTDecode単体、FlateDecode単体（それぞれPDFName、または要素数1でその
 * 名前のみのPDFArray）のいずれかを判定し、対応するデコード方式を返す。
 * それ以外（複数フィルタの連結、CCITTFaxDecode・JPXDecode・LZWDecode等）はnull。
 *
 * @param {import('pdf-lib').PDFObject | undefined} filter
 * @returns {'dct'|'flate'|null}
 */
function getDecodeKind(filter) {
  const DCT_DECODE = PDFName.of('DCTDecode');
  const FLATE_DECODE = PDFName.of('FlateDecode');
  if (filter === DCT_DECODE) return 'dct';
  if (filter === FLATE_DECODE) return 'flate';
  if (filter instanceof PDFArray && filter.size() === 1) {
    const only = filter.lookup(0);
    if (only === DCT_DECODE) return 'dct';
    if (only === FLATE_DECODE) return 'flate';
  }
  return null;
}

/**
 * ColorSpaceのコンポーネント数（1=グレースケール、3=RGB）を、安全に判定できる
 * 場合のみ返す。安全と判定できるのは DeviceGray/DeviceRGB（名前直接指定、または
 * それらを先頭要素とする配列形式）のみ。CalGray/CalRGB/ICCBasedはガンマ・
 * ホワイトポイント・ICCプロファイル等の変換をcanvas側で再現できず色がわずかに
 * ずれるリスクがあるためあえて対象外とし、それ以外（DeviceCMYK、Indexed、
 * Separation、DeviceN、判定不能なもの等）と同様nullを返す。
 *
 * @param {import('pdf-lib').PDFDict} dict
 * @returns {1 | 3 | null}
 */
function getColorSpaceComponents(dict) {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (cs === undefined) return null;

  if (cs instanceof PDFName) {
    return SAFE_COLOR_SPACE_COMPONENTS.get(cs) ?? null;
  }

  if (cs instanceof PDFArray) {
    if (cs.size() === 0) return null;
    const head = cs.lookup(0);
    if (!(head instanceof PDFName)) return null;
    return SAFE_COLOR_SPACE_COMPONENTS.get(head) ?? null;
  }

  return null;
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
 * PDFのFlateDecodeストリーム（zlib/RFC1950形式）をブラウザ標準の
 * DecompressionStreamで展開する。PDFのFlateDecodeは常にzlibラップ形式
 * （2バイトヘッダ+Adler32）なので、対応する 'deflate' を指定する
 * （生DEFLATEの'deflate-raw'や'gzip'ではない）。
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
async function inflateFlateDecode(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * 展開済みの生ピクセルバイト列（1成分=Gray、3成分=RGB、各8bit）から、
 * canvasに描画可能なImageData（RGBA）を組み立てる。
 *
 * @param {Uint8Array} rawBytes
 * @param {number} width
 * @param {number} height
 * @param {1 | 3} componentCount
 * @returns {ImageData}
 */
function buildImageDataFromRaw(rawBytes, width, height, componentCount) {
  const imageData = new ImageData(width, height);
  const dst = imageData.data;

  if (componentCount === 3) {
    for (let srcIdx = 0, dstIdx = 0; dstIdx < dst.length; srcIdx += 3, dstIdx += 4) {
      dst[dstIdx] = rawBytes[srcIdx];
      dst[dstIdx + 1] = rawBytes[srcIdx + 1];
      dst[dstIdx + 2] = rawBytes[srcIdx + 2];
      dst[dstIdx + 3] = 255;
    }
  } else {
    for (let srcIdx = 0, dstIdx = 0; dstIdx < dst.length; srcIdx += 1, dstIdx += 4) {
      const v = rawBytes[srcIdx];
      dst[dstIdx] = v;
      dst[dstIdx + 1] = v;
      dst[dstIdx + 2] = v;
      dst[dstIdx + 3] = 255;
    }
  }

  return imageData;
}

/**
 * 画像ストリームをdecodeKindに応じてデコードし、canvasに描画可能な
 * ソース（ImageBitmapまたはHTMLCanvasElement）と自然サイズを返す。
 * 呼び出し側は使用後に必ずcleanup()を呼ぶこと（ImageBitmapの解放用。
 * canvasの場合は何もしない）。
 *
 * @param {import('pdf-lib').PDFRawStream} rawStream
 * @param {{ decodeKind: 'dct'|'flate', componentCount: number, width: number, height: number }} classification
 * @returns {Promise<{ drawable: CanvasImageSource, naturalWidth: number, naturalHeight: number, cleanup: () => void }>}
 */
async function decodeImageStream(rawStream, classification) {
  const { decodeKind, componentCount, width, height } = classification;

  if (decodeKind === 'dct') {
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([rawStream.contents], { type: 'image/jpeg' }));
    } catch (err) {
      throw new Error(`JPEG画像のデコードに失敗しました: ${err?.message ?? err}`);
    }
    return {
      drawable: bitmap,
      naturalWidth: bitmap.width,
      naturalHeight: bitmap.height,
      cleanup: () => bitmap.close(),
    };
  }

  // decodeKind === 'flate'
  const inflated = await inflateFlateDecode(rawStream.contents);
  const expectedLength = width * height * componentCount;
  if (inflated.length < expectedLength) {
    throw new Error(
      `展開後の画素データが不足しています（期待値${expectedLength}バイト、実際${inflated.length}バイト）。`
    );
  }

  const imageData = buildImageDataFromRaw(inflated, width, height, componentCount);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').putImageData(imageData, 0, 0);

  return {
    drawable: canvas,
    naturalWidth: width,
    naturalHeight: height,
    cleanup: () => {},
  };
}

/**
 * 1つの画像ストリームをデコード→（必要なら縮小）→JPEG再エンコードし、
 * 新しいバイト列が元より小さい場合のみdictとcontentsを書き換える。
 *
 * @param {import('pdf-lib').PDFRawStream} rawStream
 * @param {{ quality: number, maxDimension: number | null }} level
 * @param {{ decodeKind: 'dct'|'flate', componentCount: number, width: number, height: number }} classification
 * @returns {Promise<boolean>} 実際に置き換えた場合はtrue、元のまま保持した場合はfalse
 */
async function compressImageStream(rawStream, level, classification) {
  const originalBytes = rawStream.contents;
  const { drawable, naturalWidth, naturalHeight, cleanup } = await decodeImageStream(
    rawStream,
    classification
  );

  try {
    const { newWidth, newHeight } = calculateTargetSize(naturalWidth, naturalHeight, level.maxDimension);

    const canvas = document.createElement('canvas');
    canvas.width = newWidth;
    canvas.height = newHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(drawable, 0, 0, newWidth, newHeight);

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
      return true;
    }
    // newBytesが元以上のサイズの場合は何もせず、元のcontents/dictをそのまま保持する。
    return false;
  } finally {
    cleanup();
  }
}
