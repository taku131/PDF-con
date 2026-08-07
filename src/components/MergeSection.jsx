import { useCallback, useEffect, useRef, useState } from 'react';
import { mergePdfs } from '../lib/pdfMerge';
import { formatFileSize } from '../lib/formatBytes';
import { COMPRESSION_LEVELS, compressPdf } from '../lib/pdfCompress';

const LARGE_FILE_THRESHOLD_BYTES = 10 * 1024 * 1024;
const DEFAULT_COMPRESSION_LEVEL = 'medium';

function buildDefaultFileNameBase() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `merged-${stamp}`;
}

function sanitizeFileNameBase(name) {
  return name.replace(/[\\/:*?"<>|]/g, '').trim();
}

function resolveDownloadFileName(rawName) {
  const sanitized = sanitizeFileNameBase(rawName || '').replace(/\.pdf$/i, '');
  const base = sanitized || buildDefaultFileNameBase();
  return `${base}.pdf`;
}

/**
 * ダウンロードファイル名（拡張子込み）から、拡張子を除いたベース部分に
 * "-compressed" サフィックスを付けたファイル名を組み立てる。
 * 例: "merged-20260806-120000.pdf" -> "merged-20260806-120000-compressed.pdf"
 */
function buildCompressedFileName(downloadFileName) {
  const base = downloadFileName.replace(/\.pdf$/i, '');
  return `${base}-compressed.pdf`;
}

// pdfCompress.js の skipCounts のキー -> 表示用ラベル
const SKIP_REASON_LABELS = {
  unsupportedFilter: 'JPEG/生ビットマップ以外の形式',
  hasMask: 'マスク画像を使用',
  isSoftMask: '透過マスク画像自体',
  unsafeColorSpace: '特殊なカラースペース（CMYK等）',
  customDecode: 'カスタムDecode指定',
  unsupportedBitDepth: '8bit以外の色深度',
  invalidDimensions: '不正・巨大なサイズ',
  other: 'その他',
};

/**
 * compressPdf() が返す skipCounts（理由ごとの件数）を、0件の理由を除いた
 * 読みやすい文字列（例: "JPEG/生ビットマップ以外の形式 12件、マスク画像を使用 3件"）に変換する。
 */
function describeSkipCounts(skipCounts) {
  if (!skipCounts) return '';
  return Object.entries(skipCounts)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => `${SKIP_REASON_LABELS[reason] ?? reason} ${count}件`)
    .join('、');
}

function triggerDownload(bytes, fileName) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function MergeSection({ items, disabled }) {
  const [isMerging, setIsMerging] = useState(false);
  const [error, setError] = useState(null);
  const [fileNameInput, setFileNameInput] = useState('');

  // 結合結果（成功後にのみ設定される）
  const [mergedBytes, setMergedBytes] = useState(null);
  const [mergedSize, setMergedSize] = useState(0);

  // 圧縮関連のstate
  const [compressionLevel, setCompressionLevel] = useState(DEFAULT_COMPRESSION_LEVEL);
  const [isCompressing, setIsCompressing] = useState(false);
  const [compressionProgress, setCompressionProgress] = useState(null); // { processed, total } | null
  const [compressionError, setCompressionError] = useState(null);
  const [compressedBytes, setCompressedBytes] = useState(null);
  const [compressedSize, setCompressedSize] = useState(0);
  const [compressionStats, setCompressionStats] = useState(null); // compressPdfが返すstats | null

  // stale state対策: 直近の結合に使ったitems参照を記録しておき、
  // 現在のitemsと異なる参照になったら（ファイル一覧やページ範囲が変わったら）
  // 古い結合結果・圧縮結果を破棄する。
  const lastMergedItemsRef = useRef(null);

  // itemsの「今この瞬間の最新値」を常に保持するref。レンダー本体で毎回更新するため、
  // useEffectの発火（次のレンダー）を待たずに、非同期処理の完了時点で
  // 「itemsが処理開始時から変わっていないか」を同期的に判定できる。
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // 直前に開始したmergePdfs呼び出しが使ったmergedBytes参照。compressPdf完了時に
  // 「その結合結果がまだ現役か（別の結合で置き換わっていないか）」を判定するために使う。
  const mergedBytesRef = useRef(mergedBytes);
  mergedBytesRef.current = mergedBytes;

  useEffect(() => {
    // 初回マウント時（まだ一度も結合していない = ref が null のまま）は何もリセットしない。
    if (lastMergedItemsRef.current === null) return;
    // 直前に結合した時のitemsと同じ参照なら何もしない（結合直後の再レンダー等）。
    if (lastMergedItemsRef.current === items) return;

    // items の参照が変わった = ファイル一覧・ページ範囲・並び順のいずれかが変わった。
    // 古い結合結果はもう「現在の入力」に対応しないため、結果一式を破棄する。
    lastMergedItemsRef.current = items;
    setMergedBytes(null);
    setMergedSize(0);
    setCompressionLevel(DEFAULT_COMPRESSION_LEVEL);
    setIsCompressing(false);
    setCompressionProgress(null);
    setCompressionError(null);
    setCompressedBytes(null);
    setCompressedSize(0);
    setCompressionStats(null);
  }, [items]);
  // ↑ 依存配列は [items] のみ。エフェクト内でstateの読み取りは行わず、refとpropsだけを見て
  // 判定するため、このエフェクトが自分自身を再トリガーすることはない
  // （setStateはitemsを変化させない＝無限ループにならない）。
  //
  // 注意: このエフェクトだけでは非同期処理中のレースを防げない
  // （itemsが変わった直後にmergePdfs/compressPdfの完了コールバックが古いitemsに対して
  // setStateしてしまう可能性がある）。そのため、handleClick/handleCompress側でも
  // 都度itemsRef/mergedBytesRefと突き合わせてから結果を反映する（下記参照）。

  const handleClick = useCallback(async () => {
    if (isMerging || disabled) return;
    // 処理開始時点のitems参照を固定で捕まえておく。await中にitemsが変わっても
    // このクロージャ内の値は変化しないため、完了後に「今も現役の入力か」を判定できる。
    const requestItems = items;
    setError(null);
    setIsMerging(true);
    try {
      const bytes = await mergePdfs(requestItems);

      // ダウンロード自体はクリック時点のユーザー操作に対する応答なので、
      // その後ファイル一覧が変わっていても実行する（fire-and-forgetな結果）。
      triggerDownload(bytes, resolveDownloadFileName(fileNameInput));

      // 一方、画面上の「結合結果パネル」は最新のitemsに対応しない限り表示しない
      // （stale state対策）。await中にitemsが変わっていたら、パネル用のstateは更新しない。
      if (itemsRef.current !== requestItems) return;

      // 結合に使ったitems参照を記録。これにより、次にitemsが変わるまでは
      // 上のuseEffectがリセットを発火させない。
      lastMergedItemsRef.current = requestItems;
      setMergedBytes(bytes);
      setMergedSize(bytes.byteLength);
      // 新しい結合結果が出たので、古い圧縮結果はクリアする。
      setCompressionLevel(DEFAULT_COMPRESSION_LEVEL);
      setIsCompressing(false);
      setCompressionProgress(null);
      setCompressionError(null);
      setCompressedBytes(null);
      setCompressedSize(0);
      setCompressionStats(null);
    } catch (err) {
      console.error('PDFの結合に失敗しました', err);
      if (itemsRef.current === requestItems) {
        setError(err?.message || 'PDFの結合に失敗しました。ファイルを確認して再度お試しください。');
      }
    } finally {
      // isMergingは「このコンポーネントが今まさにmergePdfsを実行中か」を表すだけの
      // フラグなので、結果が古くなっていたかどうかに関わらず必ず解除する
      // （そうしないと、items変更で結果が破棄された後もボタンが「結合中…」のまま
      // 固まってしまう）。
      setIsMerging(false);
    }
  }, [items, isMerging, disabled, fileNameInput]);

  const handleDownloadMerged = useCallback(() => {
    if (!mergedBytes) return;
    triggerDownload(mergedBytes, resolveDownloadFileName(fileNameInput));
  }, [mergedBytes, fileNameInput]);

  const handleDownloadCompressed = useCallback(() => {
    if (!compressedBytes) return;
    const downloadFileName = resolveDownloadFileName(fileNameInput);
    triggerDownload(compressedBytes, buildCompressedFileName(downloadFileName));
  }, [compressedBytes, fileNameInput]);

  const handleCompress = useCallback(async () => {
    if (!mergedBytes || isCompressing) return;
    // 処理開始時点のmergedBytes参照を固定で捕まえておく。await中に再結合されたり
    // items変更でリセットされたりして「今の」mergedBytesが変わっていたら、
    // 完了時にその結果は古い結合結果に対するものとして破棄する。
    const requestMergedBytes = mergedBytes;
    setCompressionError(null);
    setCompressedBytes(null);
    setCompressedSize(0);
    setCompressionStats(null);
    // totalが判明するまではnullのままにし、「0/0で開始済みに見える」表示を避ける
    // （JSX側でnullは「準備中」として扱う）。
    setCompressionProgress(null);
    setIsCompressing(true);
    try {
      const { bytes: resultBytes, stats } = await compressPdf(
        requestMergedBytes,
        compressionLevel,
        (progress) => {
          if (mergedBytesRef.current !== requestMergedBytes) return;
          setCompressionProgress(progress);
        }
      );

      // 完了時点でmergedBytesが別物に置き換わっていたら、この圧縮結果はもう
      // 現在のパネルに対応しないため静かに破棄する（ダウンロードボタンを出さない）。
      if (mergedBytesRef.current !== requestMergedBytes) return;

      setCompressedBytes(resultBytes);
      setCompressedSize(resultBytes.byteLength);
      setCompressionStats(stats);
    } catch (err) {
      console.error('PDFの圧縮に失敗しました', err);
      if (mergedBytesRef.current === requestMergedBytes) {
        setCompressionError(err?.message || 'PDFの圧縮に失敗しました。設定を確認して再度お試しください。');
        // 結合結果自体は失わず、レベル選択画面に戻す。
        setCompressedBytes(null);
        setCompressedSize(0);
      }
    } finally {
      if (mergedBytesRef.current === requestMergedBytes) {
        setIsCompressing(false);
        setCompressionProgress(null);
      }
    }
  }, [mergedBytes, isCompressing, compressionLevel]);

  const showCompressionSuggestion = mergedBytes != null && mergedSize > LARGE_FILE_THRESHOLD_BYTES;

  const reductionPercent =
    mergedSize > 0 ? Math.max(0, Math.round((1 - compressedSize / mergedSize) * 100)) : 0;

  return (
    <div className="merge-button-wrapper">
      <label className="merge-button-filename-label">
        ファイル名
        <span className="merge-button-filename-field">
          <input
            type="text"
            className="merge-button-filename-input"
            value={fileNameInput}
            onChange={(event) => setFileNameInput(event.target.value)}
            placeholder={buildDefaultFileNameBase()}
          />
          <span className="merge-button-filename-suffix">.pdf</span>
        </span>
      </label>
      <button type="button" className="merge-button" onClick={handleClick} disabled={disabled || isMerging}>
        {isMerging ? '結合中…' : '結合してダウンロード'}
      </button>
      {error && <p className="merge-button-error" role="alert">{error}</p>}

      {mergedBytes != null && (
        <div className="merge-result">
          <p className="merge-result__size">出力ファイルサイズ: {formatFileSize(mergedSize)}</p>
          <button type="button" className="merge-result__download" onClick={handleDownloadMerged}>
            結合済みファイルをダウンロード
          </button>

          {showCompressionSuggestion && (
            <div className="merge-result__suggestion">
              <p>ファイルサイズが大きいです。圧縮しますか？</p>

              <div className="compression-panel">
                {!isCompressing && !compressedBytes && (
                  <>
                    <div className="compression-panel__levels">
                      {Object.entries(COMPRESSION_LEVELS).map(([levelKey, level]) => (
                        <label key={levelKey} className="compression-panel__level">
                          <input
                            type="radio"
                            name="compression-level"
                            value={levelKey}
                            checked={compressionLevel === levelKey}
                            onChange={() => setCompressionLevel(levelKey)}
                          />
                          {level.label}
                        </label>
                      ))}
                    </div>
                    <button type="button" className="compression-panel__run-button" onClick={handleCompress}>
                      この設定で圧縮
                    </button>
                  </>
                )}

                {isCompressing && (
                  <div className="compression-panel__progress">
                    {(() => {
                      // compressionProgressがnull（まだ最初のonProgressが来ていない＝
                      // 対象画像の洗い出し中）の間は、進捗0%の「準備中」表示にする。
                      // ここで total を 0 扱いにして幅100%にしてしまうと、開始直後に
                      // 完了したように見えてしまうため、未着手と「対象0件で完了」は
                      // あえて区別せず、どちらも短時間の暫定表示として0%側に倒す。
                      const hasProgress = compressionProgress != null;
                      const total = compressionProgress?.total ?? 0;
                      const processed = compressionProgress?.processed ?? 0;
                      const hasTotal = hasProgress && total > 0;
                      const percent = hasTotal ? Math.min(100, Math.round((processed / total) * 100)) : 0;
                      return (
                        <>
                          <div className="compression-panel__progress-bar">
                            <div
                              className="compression-panel__progress-fill"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                          <p className="compression-panel__progress-label">
                            {hasTotal ? `画像 ${processed}/${total} を処理中…` : '準備中…'}
                          </p>
                        </>
                      );
                    })()}
                  </div>
                )}

                {compressionError && (
                  <p className="compression-panel__error" role="alert">
                    {compressionError}
                  </p>
                )}

                {!isCompressing && compressedBytes != null && (
                  <div className="compression-panel__result">
                    <p>
                      圧縮後のファイルサイズ: {formatFileSize(compressedSize)}（{reductionPercent}%削減）
                    </p>
                    {compressionStats && (
                      <p className="compression-panel__diagnostics">
                        対象画像: 合計{compressionStats.totalImages}件中{compressionStats.eligibleImages}件が圧縮対象、
                        実際に{compressionStats.replacedImages}件を圧縮しました。
                        {compressionStats.totalImages > compressionStats.eligibleImages && (
                          <>
                            {' '}
                            対象外の内訳:{' '}
                            {describeSkipCounts(compressionStats.skipCounts)}。
                          </>
                        )}
                        {compressionStats.totalImages > 0 && compressionStats.eligibleImages === 0 && (
                          <>
                            {' '}
                            この場合、画像以外（フォントの埋め込み等）がファイルサイズの大半を占めていることも考えられます。
                          </>
                        )}
                      </p>
                    )}
                    <button type="button" className="compression-panel__download" onClick={handleDownloadCompressed}>
                      圧縮版をダウンロード
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
