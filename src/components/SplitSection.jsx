import { useCallback, useMemo, useState } from 'react';
import { zipSync } from 'fflate';
import FileDropzone from './FileDropzone';
import { getPdfInfo, validatePdfFile } from '../lib/pdfThumbnail';
import { splitPdf } from '../lib/pdfSplit';
import { parsePageRange } from '../lib/pageRange';

const MODES = [
  { value: 'range', label: 'ページ範囲指定' },
  { value: 'interval', label: '定数ページごと' },
  { value: 'each', label: '1ページごとに全分割' },
];

const DEFAULT_INTERVAL_PAGE_SIZE = '5';

function buildDefaultFileNameBase() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `split-${stamp}`;
}

function sanitizeFileNameBase(name) {
  return name.replace(/[\\/:*?"<>|]/g, '').trim();
}

function resolveDownloadFileName(rawName) {
  const sanitized = sanitizeFileNameBase(rawName || '').replace(/\.zip$/i, '');
  const base = sanitized || buildDefaultFileNameBase();
  return `${base}.zip`;
}

function triggerDownload(bytes, fileName) {
  const blob = new Blob([bytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * splitPdf() が返す各ファイルの name は担当A側の命名規則により基本的には
 * 一意になる想定だが、念のため同名が発生した場合はZIP内で上書きされて
 * ファイルが消えてしまわないよう、末尾に " (2)" のような連番を振って
 * 重複を回避する。
 */
function dedupeFileName(name, usedNames) {
  if (!usedNames.has(name)) return name;
  const dotIndex = name.lastIndexOf('.');
  const base = dotIndex > 0 ? name.slice(0, dotIndex) : name;
  const ext = dotIndex > 0 ? name.slice(dotIndex) : '';
  let counter = 2;
  let candidate = `${base} (${counter})${ext}`;
  while (usedNames.has(candidate)) {
    counter += 1;
    candidate = `${base} (${counter})${ext}`;
  }
  return candidate;
}

export default function SplitSection() {
  // --- ファイル選択関連 ---
  const [fileError, setFileError] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [pageCount, setPageCount] = useState(null);
  const [pdfBytes, setPdfBytes] = useState(null); // ArrayBuffer（splitPdfに渡す元データ）

  // --- 分割方法・入力値 ---
  const [mode, setMode] = useState('range');
  const [rangeInput, setRangeInput] = useState('');
  const [intervalPageSize, setIntervalPageSize] = useState(DEFAULT_INTERVAL_PAGE_SIZE);

  // --- ダウンロードファイル名 ---
  const [fileNameInput, setFileNameInput] = useState('');

  // --- 実行状態 ---
  const [isSplitting, setIsSplitting] = useState(false);
  const [progress, setProgress] = useState(null); // { processed, total } | null
  const [splitError, setSplitError] = useState(null);

  const handleFilesAdded = useCallback(async (files) => {
    if (!files || files.length === 0) return;

    if (files.length > 1) {
      // 複数ファイルがドロップされた場合はドロップ全体を拒否する
      // （どれか1つを暗黙的に採用すると、ユーザーが意図しないファイルで
      // 分割されてしまう恐れがあるため、明示的にやり直してもらう）。
      setFileError(
        `PDF分割は1ファイルのみ選択できます（${files.length}件がドロップされました）。1つだけ選び直してください。`
      );
      return;
    }

    const file = files[0];

    // 新しいファイル選択を開始するので、前回の選択・分割関連の状態を全てリセットする
    setFileError(null);
    setSplitError(null);
    setSelectedFile(null);
    setPageCount(null);
    setPdfBytes(null);
    setProgress(null);

    const validation = await validatePdfFile(file);
    if (!validation.ok) {
      setFileError(validation.error || 'PDFファイルの検証に失敗しました。');
      return;
    }

    let doc;
    try {
      const arrayBuffer = await file.arrayBuffer();
      const info = await getPdfInfo(arrayBuffer);
      doc = info.doc;
      setSelectedFile(file);
      setPageCount(info.pageCount);
      setPdfBytes(arrayBuffer);
    } catch (err) {
      console.error('PDFの読み込みに失敗しました', err);
      setFileError(
        err?.message || 'PDFの読み込みに失敗しました。ファイルを確認して再度お試しください。'
      );
    } finally {
      // ページ数取得だけが目的でdocを使い回す予定はないため、ここで解放する
      try {
        await doc?.destroy();
      } catch {
        /* noop */
      }
    }
  }, []);

  const handleDropzoneError = useCallback((message) => {
    setFileError(message);
  }, []);

  // 現在の入力内容から「何ファイルに分割されるか」を計算する。
  // 明らかに不正な値（segmentsが0件、pageSizeが0や非数値等）の場合はnullを返し、
  // 実行ボタンを無効化する材料にする。厳密な範囲構文チェック等はsplitPdf実行時に任せる。
  const parsedSegments = useMemo(
    () =>
      rangeInput
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    [rangeInput]
  );

  const previewCount = useMemo(() => {
    if (!pageCount || pageCount < 1) return null;

    if (mode === 'range') {
      if (parsedSegments.length === 0) return null;
      // 件数を表示する前に各セグメントを実際にパースし、1つでも不正なら
      // 「N個に分割されます」という確定的な表示を出さない
      // （不正な入力のまま安心して実行ボタンを押せてしまうのを防ぐ）。
      const allValid = parsedSegments.every(
        (segment) => parsePageRange(segment, pageCount).error === null
      );
      return allValid ? parsedSegments.length : null;
    }

    if (mode === 'interval') {
      const pageSizeNum = Number(intervalPageSize);
      if (!Number.isInteger(pageSizeNum) || pageSizeNum < 1) return null;
      return Math.ceil(pageCount / pageSizeNum);
    }

    if (mode === 'each') {
      return pageCount;
    }

    return null;
  }, [mode, parsedSegments, intervalPageSize, pageCount]);

  const canRun =
    selectedFile != null &&
    pdfBytes != null &&
    !isSplitting &&
    previewCount != null &&
    previewCount > 0;

  const handleRunSplit = useCallback(async () => {
    if (!canRun || !pdfBytes) return;

    const options =
      mode === 'range'
        ? { segments: parsedSegments }
        : mode === 'interval'
          ? { pageSize: Number(intervalPageSize) }
          : {};

    setSplitError(null);
    setProgress(null);
    setIsSplitting(true);
    try {
      // splitPdf側の実装がバッファをtransfer/detachする可能性を考慮し、
      // 元のpdfBytes（再実行時にも使い回す）とは別のコピーを渡す。
      const bytesCopy = new Uint8Array(pdfBytes.slice(0));
      const results = await splitPdf(bytesCopy, mode, options, (p) => setProgress(p));

      const usedNames = new Set();
      const zipEntries = {};
      for (const item of results) {
        const name = dedupeFileName(item.name, usedNames);
        usedNames.add(name);
        zipEntries[name] = item.bytes;
      }

      const zipBytes = zipSync(zipEntries);
      triggerDownload(zipBytes, resolveDownloadFileName(fileNameInput));
    } catch (err) {
      console.error('PDFの分割に失敗しました', err);
      setSplitError(
        err?.message || 'PDFの分割に失敗しました。入力内容を確認して再度お試しください。'
      );
    } finally {
      setIsSplitting(false);
      setProgress(null);
    }
  }, [canRun, pdfBytes, mode, parsedSegments, intervalPageSize, fileNameInput]);

  const hasProgress = progress != null;
  const progressTotal = progress?.total ?? 0;
  const progressProcessed = progress?.processed ?? 0;
  const hasProgressTotal = hasProgress && progressTotal > 0;
  const progressPercent = hasProgressTotal
    ? Math.min(100, Math.round((progressProcessed / progressTotal) * 100))
    : 0;

  return (
    <div className="split-section">
      <div className="split-section__dropzone">
        <FileDropzone
          onFilesAdded={handleFilesAdded}
          onError={handleDropzoneError}
          disabled={isSplitting}
        />
      </div>

      {fileError && (
        <p className="split-section__error" role="alert">
          {fileError}
        </p>
      )}

      {selectedFile && pageCount != null && (
        <p className="split-section__file-info">
          {selectedFile.name}（全{pageCount}ページ）
        </p>
      )}

      {selectedFile && pageCount != null && (
        <>
          <div className="split-section__modes">
            {MODES.map((m) => (
              <label key={m.value} className="split-section__mode">
                <input
                  type="radio"
                  name="split-mode"
                  value={m.value}
                  checked={mode === m.value}
                  onChange={() => setMode(m.value)}
                  disabled={isSplitting}
                />
                {m.label}
              </label>
            ))}
          </div>

          {mode === 'range' && (
            <input
              type="text"
              className="split-section__range-input"
              value={rangeInput}
              onChange={(event) => setRangeInput(event.target.value)}
              placeholder="1-5;6-10;11-15"
              disabled={isSplitting}
            />
          )}

          {mode === 'interval' && (
            <input
              type="number"
              className="split-section__interval-input"
              value={intervalPageSize}
              onChange={(event) => setIntervalPageSize(event.target.value)}
              min="1"
              step="1"
              disabled={isSplitting}
            />
          )}

          <p className="split-section__preview-count">
            {previewCount != null && previewCount > 0
              ? `${previewCount}個のファイルに分割されます`
              : '入力内容を確認してください（分割するファイル数を計算できません）'}
          </p>

          <label className="split-section__filename-label">
            ファイル名
            <span className="merge-button-filename-field">
              <input
                type="text"
                className="merge-button-filename-input"
                value={fileNameInput}
                onChange={(event) => setFileNameInput(event.target.value)}
                placeholder={buildDefaultFileNameBase()}
                disabled={isSplitting}
              />
              <span className="merge-button-filename-suffix">.zip</span>
            </span>
          </label>

          <button
            type="button"
            className="split-section__run-button"
            onClick={handleRunSplit}
            disabled={!canRun}
          >
            {isSplitting ? '分割中…' : '分割してダウンロード'}
          </button>

          {isSplitting && (
            <div className="split-section__progress">
              <div className="split-section__progress-bar">
                <div
                  className="split-section__progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <p className="split-section__progress-label">
                {hasProgressTotal
                  ? `${progressProcessed}/${progressTotal}個のファイルを作成中…`
                  : '準備中…'}
              </p>
            </div>
          )}

          {splitError && (
            <p className="split-section__error" role="alert">
              {splitError}
            </p>
          )}
        </>
      )}
    </div>
  );
}
