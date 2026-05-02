import "./style.css";

type ExtractedFrame = {
  timeSeconds: number;
  canvas: HTMLCanvasElement;
};

type SheetSpriteJson = {
  sheetCellIndex: number;
  row: number;
  col: number;
  sampleIndex: number;
  timeSeconds: number;
};

type SheetManifestJson = {
  version: 1;
  name: string;
  exportedAt: string;
  source: {
    kind: "video";
    fileName: string | null;
  };
  chroma: {
    greenDominanceMin: number;
    greenChannelMin: number;
    softness: number;
    spillCleanup: number;
  };
  grid: {
    columns: number;
    rows: number;
    cellWidth: number;
    cellHeight: number;
  };
  sheet: {
    widthPx: number;
    heightPx: number;
    format: "webp";
    /** Lossy WebP encoder quality, 0–1 (see HTMLCanvasElement.toBlob). */
    quality: number;
  };
  sprites: SheetSpriteJson[];
  counts: {
    samplesExtracted: number;
    spritesKept: number;
    cellsTotal: number;
  };
};

const app = document.querySelector<HTMLDivElement>("#app")!;

/** Lossy WebP quality passed to `canvas.toBlob(..., "image/webp", quality)`. */
const WEBP_EXPORT_QUALITY = 0.82;

function sanitizeFileBase(name: string): string {
  const trimmed = name.trim() || "spritesheet";
  return trimmed.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_|_$/g, "") || "spritesheet";
}

function applyChromaKey(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  greenDominanceMin: number,
  greenChannelMin: number,
  softness: number,
  spillCleanup: number,
): void {
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const feather = Math.max(0, softness);
  const gBand = feather * 0.7;
  const invNorm = 1 / (255 * Math.sqrt(3));

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]!;
    const g = d[i + 1]!;
    const b = d[i + 2]!;
    const maxRb = Math.max(r, b);
    const dom = g - maxRb;
    const distKey = Math.hypot(r, g - 255, b) * invNorm;

    let keyed = 0;
    if (dom >= greenDominanceMin && g >= greenChannelMin) {
      keyed = 1;
    } else if (feather > 0) {
      const tDom = (dom - (greenDominanceMin - feather * 1.2)) / (feather * 1.2 + 0.001);
      const tG = (g - (greenChannelMin - gBand)) / (gBand + 0.001);
      keyed = Math.max(0, Math.min(1, Math.min(tDom, tG)));
    }

    if (g > maxRb && distKey < 0.58) {
      const near = Math.max(0, 1 - distKey / 0.58) * (g >= greenChannelMin * 0.35 ? 1 : 0);
      keyed = Math.max(keyed, near * 0.94);
    }

    if (keyed > 0) {
      d[i + 3] = Math.round((1 - keyed) * d[i + 3]!);
    }
  }

  const spill = Math.max(0, Math.min(1, spillCleanup));
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]!;
    if (a === 0) continue;
    let g = d[i + 1]!;
    const r = d[i]!;
    const b = d[i + 2]!;
    const maxRb = Math.max(r, b);
    if (g > maxRb) {
      const excess = g - maxRb;
      g = maxRb + excess * (1 - spill);
      d[i + 1] = Math.round(Math.min(255, Math.max(0, g)));
    }
  }

  ctx.putImageData(img, 0, 0);
}

async function seekVideo(video: HTMLVideoElement, t: number): Promise<void> {
  const target = Number.isFinite(video.duration)
    ? Math.min(Math.max(0, t), Math.max(0, video.duration - 1e-4))
    : Math.max(0, t);

  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      resolve();
    };
    const onError = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      reject(new Error("Video seek failed"));
    };
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    video.currentTime = target;
  });
}

async function extractFrames(
  video: HTMLVideoElement,
  count: number,
  outW: number,
  outH: number,
  greenDom: number,
  greenMin: number,
  softness: number,
  spillCleanup: number,
  onProgress?: (done: number, total: number) => void,
): Promise<ExtractedFrame[]> {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Video duration is not ready. Try again in a moment.");
  }

  const frames: ExtractedFrame[] = [];
  for (let i = 0; i < count; i++) {
    const t = duration * ((i + 0.5) / count);
    await seekVideo(video, t);

    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d", { alpha: true });
    if (!ctx) throw new Error("Could not create canvas context");
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw <= 0 || vh <= 0) {
      throw new Error("Video frame size not available. Wait a moment and try again.");
    }
    const scale = Math.min(outW / vw, outH / vh);
    const dw = Math.max(1, Math.round(vw * scale));
    const dh = Math.max(1, Math.round(vh * scale));
    const ox = Math.floor((outW - dw) / 2);
    const oy = Math.floor((outH - dh) / 2);
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(video, 0, 0, vw, vh, ox, oy, dw, dh);
    applyChromaKey(ctx, outW, outH, greenDom, greenMin, softness, spillCleanup);

    frames.push({ timeSeconds: t, canvas: c });
    onProgress?.(i + 1, count);
  }
  return frames;
}

function buildUi(): {
  els: {
    drop: HTMLLabelElement;
    fileInput: HTMLInputElement;
    video: HTMLVideoElement;
    videoWrap: HTMLDivElement;
    frameCount: HTMLInputElement;
    columns: HTMLInputElement;
    spriteW: HTMLInputElement;
    spriteH: HTMLInputElement;
    greenDom: HTMLInputElement;
    greenMin: HTMLInputElement;
    softness: HTMLInputElement;
    softnessVal: HTMLSpanElement;
    spill: HTMLInputElement;
    spillVal: HTMLSpanElement;
    extractBtn: HTMLButtonElement;
    cullPanel: HTMLDivElement;
    spriteGrid: HTMLDivElement;
    sheetName: HTMLInputElement;
    exportBtn: HTMLButtonElement;
    status: HTMLDivElement;
    keepAllBtn: HTMLButtonElement;
    dropSelBtn: HTMLButtonElement;
    invertBtn: HTMLButtonElement;
    previewBtn: HTMLButtonElement;
    stats: HTMLSpanElement;
  };
} {
  app.innerHTML = `
    <header class="hero">
      <h1>Chroma sprite sheets</h1>
      <p>
        Load a green-screen MP4, sample frames evenly, strip the matte, drop the bad cells,
        then export a fixed-size lossy WebP sheet plus JSON metadata.
      </p>
    </header>

    <section class="panel" id="panel-import">
      <h2>1 · Video</h2>
      <label class="drop" id="drop">
        <input id="file" type="file" accept="video/mp4,video/webm,video/*" />
        <div><strong>Drop an MP4</strong> or click to browse.</div>
        <div style="margin-top:0.5rem;font-size:0.85rem;">Grok Imagine exports work well; green should be fairly pure.</div>
      </label>
      <div class="video-row hidden" id="video-row">
        <video id="preview" class="preview" playsinline muted></video>
      </div>
    </section>

    <section class="panel hidden" id="panel-controls">
      <h2>2 · Sample &amp; key</h2>
      <div class="controls-grid">
        <label class="field">Sprite count
          <input type="number" id="frame-count" min="1" max="256" value="24" />
          <span class="hint">Evenly spaced across the timeline · grid size is fixed from this</span>
        </label>
        <label class="field">Columns
          <input type="number" id="columns" min="1" max="32" value="8" />
        </label>
        <label class="field">Cell width (px)
          <input type="number" id="sprite-w" min="32" max="1024" value="256" />
        </label>
        <label class="field">Cell height (px)
          <input type="number" id="sprite-h" min="32" max="1024" value="256" />
          <span class="hint">Video is letterboxed inside the cell (aspect preserved)</span>
        </label>
        <label class="field">Green dominance ≥
          <input type="number" id="green-dom" min="0" max="255" value="14" />
          <span class="hint">g − max(r,b); lower keys more aggressively</span>
        </label>
        <label class="field">Green channel ≥
          <input type="number" id="green-min" min="0" max="255" value="72" />
        </label>
        <label class="field">Edge softness
          <input type="range" id="softness" min="0" max="40" value="18" />
          <span class="range-value" id="softness-val">18</span>
        </label>
        <label class="field">Spill cleanup
          <input type="range" id="spill" min="0" max="100" value="90" />
          <span class="range-value" id="spill-val">90%</span>
          <span class="hint">Removes green fringing on the subject (edges)</span>
        </label>
      </div>
      <div class="actions">
        <button type="button" class="primary" id="extract" disabled>Extract frames</button>
      </div>
      <div class="status" id="status"></div>
    </section>

    <section class="panel hidden" id="panel-cull">
      <h2>3 · Cull</h2>
      <div class="cull-header">
        <span class="cull-stats" id="cull-stats"></span>
        <div class="actions" style="margin:0">
          <button type="button" id="btn-keep-all">Keep all</button>
          <button type="button" class="danger-ghost" id="btn-drop-all">Mark all removed</button>
          <button type="button" id="btn-invert">Invert marks</button>
          <button type="button" class="preview-playback" id="btn-preview-kept">Preview kept playback</button>
        </div>
      </div>
      <p class="cull-hint">Click a tile to toggle removed. <kbd style="font:inherit;border:1px solid var(--border);padding:1px 6px;border-radius:4px;">←</kbd>
      <kbd style="font:inherit;border:1px solid var(--border);padding:1px 6px;border-radius:4px;">→</kbd> move · <kbd style="font:inherit;border:1px solid var(--border);padding:1px 6px;border-radius:4px;">Space</kbd> or <kbd style="font:inherit;border:1px solid var(--border);padding:1px 6px;border-radius:4px;">Delete</kbd> toggle · <kbd style="font:inherit;border:1px solid var(--border);padding:1px 6px;border-radius:4px;">Enter</kbd> export when focused below</p>
      <div class="sprite-grid" id="sprite-grid"></div>

      <h2 style="margin-top:1.35rem">4 · Export</h2>
      <div class="export-row">
        <label class="field">Spritesheet name
          <input type="text" id="sheet-name" placeholder="e.g. jump_cycle" autocomplete="off" />
        </label>
        <button type="button" class="primary" id="export" disabled>Download WebP + JSON</button>
      </div>
    </section>
  `;

  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  return {
    els: {
      drop: $("drop"),
      fileInput: $("file"),
      video: $("preview"),
      videoWrap: $("video-row"),
      frameCount: $("frame-count"),
      columns: $("columns"),
      spriteW: $("sprite-w"),
      spriteH: $("sprite-h"),
      greenDom: $("green-dom"),
      greenMin: $("green-min"),
      softness: $("softness"),
      softnessVal: $("softness-val"),
      spill: $("spill"),
      spillVal: $("spill-val"),
      extractBtn: $("extract"),
      cullPanel: $("panel-cull"),
      spriteGrid: $("sprite-grid"),
      sheetName: $("sheet-name"),
      exportBtn: $("export"),
      status: $("status"),
      keepAllBtn: $("btn-keep-all"),
      dropSelBtn: $("btn-drop-all"),
      invertBtn: $("btn-invert"),
      previewBtn: $("btn-preview-kept"),
      stats: $("cull-stats"),
    },
  };
}

function main(): void {
  const { els } = buildUi();
  const panelControls = document.getElementById("panel-controls")!;

  const previewOverlay = document.createElement("div");
  previewOverlay.id = "preview-overlay";
  previewOverlay.className = "preview-overlay hidden";
  previewOverlay.setAttribute("aria-hidden", "true");
  previewOverlay.innerHTML = `
    <div class="preview-overlay__scrim" id="preview-scrim" tabindex="-1"></div>
    <div class="preview-overlay__panel" role="dialog" aria-modal="true" aria-labelledby="preview-dialog-title">
      <div class="preview-overlay__bar">
        <div class="preview-overlay__title-block">
          <span id="preview-dialog-title" class="preview-overlay__title">Kept frames — playback</span>
          <span class="preview-overlay__counter" id="preview-counter">0 / 0</span>
        </div>
        <div class="preview-overlay__controls">
          <label class="field preview-fps-label">FPS
            <input type="number" id="preview-fps" min="1" max="60" value="12" />
          </label>
          <button type="button" class="primary" id="preview-play-pause">Pause</button>
          <button type="button" id="preview-close-btn">Close</button>
        </div>
      </div>
      <div class="preview-overlay__stage">
        <canvas id="preview-stage" width="256" height="256"></canvas>
      </div>
    </div>
  `;
  document.body.appendChild(previewOverlay);

  const previewScrim = previewOverlay.querySelector<HTMLDivElement>("#preview-scrim")!;
  const previewCounter = previewOverlay.querySelector<HTMLSpanElement>("#preview-counter")!;
  const previewCanvas = previewOverlay.querySelector<HTMLCanvasElement>("#preview-stage")!;
  const previewPlayPause = previewOverlay.querySelector<HTMLButtonElement>("#preview-play-pause")!;
  const previewCloseBtn = previewOverlay.querySelector<HTMLButtonElement>("#preview-close-btn")!;
  const previewFpsInput = previewOverlay.querySelector<HTMLInputElement>("#preview-fps")!;

  let previewAnimRaf = 0;
  let previewOpen = false;
  let previewIdx = 0;
  let previewPlaying = true;
  let previewLastTs = 0;
  let previewAccum = 0;

  let objectUrl: string | null = null;
  let fileName: string | null = null;
  let frames: ExtractedFrame[] = [];
  let removed: boolean[] = [];
  let focusedIdx = 0;
  let gridCols = 8;
  let gridRows = 1;
  let cellW = 256;
  let cellH = 256;

  const getKeptFramesInOrder = (): ExtractedFrame[] => {
    const list: ExtractedFrame[] = [];
    frames.forEach((fr, i) => {
      if (!removed[i]) list.push(fr);
    });
    return list;
  };

  const closePreview = () => {
    if (!previewOpen) return;
    previewOpen = false;
    previewLastTs = 0;
    previewAccum = 0;
    cancelAnimationFrame(previewAnimRaf);
    previewOverlay.classList.add("hidden");
    previewOverlay.setAttribute("aria-hidden", "true");
    document.body.classList.remove("preview-open");
  };

  const drawPreviewFrame = (list: ExtractedFrame[], idx: number) => {
    if (!list.length) return;
    const src = list[idx]!.canvas;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 40;
    const maxW = Math.max(120, vw - margin * 2);
    const maxH = Math.max(120, vh - 150);
    const ar = src.width / src.height;
    let dw = maxW;
    let dh = dw / ar;
    if (dh > maxH) {
      dh = maxH;
      dw = dh * ar;
    }
    dw = Math.max(32, Math.floor(dw));
    dh = Math.max(32, Math.floor(dh));

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    previewCanvas.style.width = `${dw}px`;
    previewCanvas.style.height = `${dh}px`;
    previewCanvas.width = Math.round(dw * dpr);
    previewCanvas.height = Math.round(dh * dpr);
    const ctx = previewCanvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(src, 0, 0, dw, dh);
  };

  const previewTick = (ts: number) => {
    if (!previewOpen) return;
    const list = getKeptFramesInOrder();
    if (!list.length) {
      closePreview();
      setStatus("No kept frames to preview.", true);
      return;
    }
    if (previewIdx >= list.length) previewIdx = 0;

    if (previewLastTs === 0) previewLastTs = ts;
    const dt = ts - previewLastTs;
    previewLastTs = ts;

    const fps = Math.max(1, Math.min(60, Math.floor(Number(previewFpsInput.value) || 12)));
    previewFpsInput.value = String(fps);

    if (previewPlaying) {
      previewAccum += dt;
      const frameMs = 1000 / fps;
      while (previewAccum >= frameMs) {
        previewAccum -= frameMs;
        previewIdx = (previewIdx + 1) % list.length;
      }
    }

    previewCounter.textContent = `${previewIdx + 1} / ${list.length}`;
    drawPreviewFrame(list, previewIdx);
    previewAnimRaf = requestAnimationFrame(previewTick);
  };

  const openPreview = () => {
    const list = getKeptFramesInOrder();
    if (!list.length) {
      setStatus("Keep at least one frame to preview playback.", true);
      return;
    }
    previewOpen = true;
    previewIdx = 0;
    previewPlaying = true;
    previewLastTs = 0;
    previewAccum = 0;
    previewPlayPause.textContent = "Pause";
    previewOverlay.classList.remove("hidden");
    previewOverlay.setAttribute("aria-hidden", "false");
    document.body.classList.add("preview-open");
    cancelAnimationFrame(previewAnimRaf);
    previewAnimRaf = requestAnimationFrame(previewTick);
    void previewScrim.focus({ preventScroll: true });
  };

  previewScrim.addEventListener("click", closePreview);
  previewCloseBtn.addEventListener("click", closePreview);
  previewPlayPause.addEventListener("click", () => {
    previewPlaying = !previewPlaying;
    previewPlayPause.textContent = previewPlaying ? "Pause" : "Play";
  });

  window.addEventListener("resize", () => {
    if (!previewOpen) return;
    const list = getKeptFramesInOrder();
    if (list.length) drawPreviewFrame(list, Math.min(previewIdx, list.length - 1));
  });

  els.previewBtn.addEventListener("click", openPreview);

  const setStatus = (msg: string, isError = false) => {
    els.status.textContent = msg;
    els.status.classList.toggle("error", isError);
  };

  const revoke = () => {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  };

  const loadFile = (file: File | undefined) => {
    if (!file) return;
    closePreview();
    revoke();
    objectUrl = URL.createObjectURL(file);
    fileName = file.name;
    els.video.src = objectUrl;
    els.videoWrap.classList.remove("hidden");
    panelControls.classList.remove("hidden");
    els.cullPanel.classList.add("hidden");
    els.spriteGrid.innerHTML = "";
    frames = [];
    removed = [];
    els.extractBtn.disabled = true;
    els.exportBtn.disabled = true;
    setStatus("Loading video metadata…");

    const onMeta = () => {
      els.video.removeEventListener("loadedmetadata", onMeta);
      els.extractBtn.disabled = false;
      setStatus("Ready — tune chroma if needed, then extract frames.");
    };
    els.video.addEventListener("loadedmetadata", onMeta);
  };

  els.drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.drop.classList.add("drag");
  });
  els.drop.addEventListener("dragleave", () => els.drop.classList.remove("drag"));
  els.drop.addEventListener("drop", (e) => {
    e.preventDefault();
    els.drop.classList.remove("drag");
    const f = e.dataTransfer?.files[0];
    if (f) loadFile(f);
  });
  els.fileInput.addEventListener("change", () => {
    loadFile(els.fileInput.files?.[0]);
    els.fileInput.value = "";
  });

  els.softness.addEventListener("input", () => {
    els.softnessVal.textContent = els.softness.value;
  });
  els.spill.addEventListener("input", () => {
    els.spillVal.textContent = `${els.spill.value}%`;
  });

  const updateStats = () => {
    const kept = removed.reduce((n, r) => n + (r ? 0 : 1), 0);
    els.stats.innerHTML = `<strong>${kept}</strong> kept · <span style="color:var(--muted)">${removed.length} sampled</span> · sheet cells ${gridCols}×${gridRows} (${gridCols * gridRows})`;
    els.exportBtn.disabled = kept === 0;
    els.previewBtn.disabled = kept === 0;
  };

  const renderTiles = () => {
    els.spriteGrid.innerHTML = "";
    frames.forEach((fr, idx) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "tile";
      tile.dataset.index = String(idx + 1);
      tile.setAttribute(
        "aria-label",
        removed[idx] ? `Frame ${idx + 1} removed, restore` : `Frame ${idx + 1}, remove`,
      );
      if (removed[idx]) tile.classList.add("removed");
      if (idx === focusedIdx) tile.classList.add("focused");
      tile.appendChild(fr.canvas);
      tile.addEventListener("click", () => {
        focusedIdx = idx;
        removed[idx] = !removed[idx];
        renderTiles();
        updateStats();
      });
      tile.addEventListener("focus", () => {
        focusedIdx = idx;
        els.spriteGrid.querySelectorAll(".tile").forEach((t, i) => {
          t.classList.toggle("focused", i === focusedIdx);
        });
      });
      els.spriteGrid.appendChild(tile);
    });
  };

  els.keepAllBtn.addEventListener("click", () => {
    removed = removed.map(() => false);
    renderTiles();
    updateStats();
  });
  els.dropSelBtn.addEventListener("click", () => {
    removed = removed.map(() => true);
    renderTiles();
    updateStats();
  });
  els.invertBtn.addEventListener("click", () => {
    removed = removed.map((r) => !r);
    renderTiles();
    updateStats();
  });

  els.extractBtn.addEventListener("click", async () => {
    const count = Math.max(1, Math.min(256, Math.floor(Number(els.frameCount.value) || 1)));
    gridCols = Math.max(1, Math.min(32, Math.floor(Number(els.columns.value) || 1)));
    cellW = Math.max(32, Math.min(1024, Math.floor(Number(els.spriteW.value) || 256)));
    cellH = Math.max(32, Math.min(1024, Math.floor(Number(els.spriteH.value) || 256)));
    gridRows = Math.max(1, Math.ceil(count / gridCols));

    const greenDom = Math.max(0, Math.min(255, Number(els.greenDom.value) || 0));
    const greenMin = Math.max(0, Math.min(255, Number(els.greenMin.value) || 0));
    const softness = Math.max(0, Math.min(40, Number(els.softness.value) || 0));
    const spillCleanup = Math.max(0, Math.min(1, Number(els.spill.value) / 100));

    els.frameCount.value = String(count);
    els.columns.value = String(gridCols);

    els.extractBtn.disabled = true;
    setStatus(`Extracting ${count} frames…`);

    try {
      frames = await extractFrames(
        els.video,
        count,
        cellW,
        cellH,
        greenDom,
        greenMin,
        softness,
        spillCleanup,
        (done, total) => setStatus(`Extracting frames… ${done}/${total}`),
      );
      removed = frames.map(() => false);
      focusedIdx = 0;
      els.cullPanel.classList.remove("hidden");
      renderTiles();
      updateStats();
      (els.spriteGrid.children[0] as HTMLButtonElement | undefined)?.focus();
      setStatus(`Extracted ${count} frames. Mark any you want to discard.`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e), true);
    } finally {
      els.extractBtn.disabled = false;
    }
  });

  const downloadBlob = (blob: Blob, name: string) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    queueMicrotask(() => URL.revokeObjectURL(a.href));
  };

  els.exportBtn.addEventListener("click", async () => {
    const base = sanitizeFileBase(els.sheetName.value || "spritesheet");
    const sheetW = gridCols * cellW;
    const sheetH = gridRows * cellH;
    const sheet = document.createElement("canvas");
    sheet.width = sheetW;
    sheet.height = sheetH;
    const sctx = sheet.getContext("2d", { alpha: true });
    if (!sctx) return;

    sctx.clearRect(0, 0, sheetW, sheetH);

    const sprites: SheetSpriteJson[] = [];
    let cell = 0;
    frames.forEach((fr, sampleIndex) => {
      if (removed[sampleIndex]) return;
      const row = Math.floor(cell / gridCols);
      const col = cell % gridCols;
      sctx.drawImage(fr.canvas, col * cellW, row * cellH, cellW, cellH);
      sprites.push({
        sheetCellIndex: cell,
        row,
        col,
        sampleIndex,
        timeSeconds: Number(fr.timeSeconds.toFixed(4)),
      });
      cell += 1;
    });

    const webpBlob = await new Promise<Blob | null>((res) =>
      sheet.toBlob((b) => res(b), "image/webp", WEBP_EXPORT_QUALITY),
    );
    if (!webpBlob) {
      setStatus("Could not encode WebP (try a Chromium-based browser).", true);
      return;
    }

    const manifest: SheetManifestJson = {
      version: 1,
      name: base,
      exportedAt: new Date().toISOString(),
      source: { kind: "video", fileName },
      chroma: {
        greenDominanceMin: Number(els.greenDom.value),
        greenChannelMin: Number(els.greenMin.value),
        softness: Number(els.softness.value),
        spillCleanup: Math.round(Number(els.spill.value)) / 100,
      },
      grid: {
        columns: gridCols,
        rows: gridRows,
        cellWidth: cellW,
        cellHeight: cellH,
      },
      sheet: {
        widthPx: sheetW,
        heightPx: sheetH,
        format: "webp",
        quality: WEBP_EXPORT_QUALITY,
      },
      sprites,
      counts: {
        samplesExtracted: frames.length,
        spritesKept: sprites.length,
        cellsTotal: gridCols * gridRows,
      },
    };

    downloadBlob(webpBlob, `${base}.webp`);
    const jsonStr = JSON.stringify(manifest, null, 2);
    downloadBlob(new Blob([jsonStr], { type: "application/json" }), `${base}.json`);
    setStatus(`Saved ${base}.webp and ${base}.json`);
  });

  window.addEventListener("keydown", (e) => {
    if (!previewOverlay.classList.contains("hidden")) {
      if (e.key === "Escape") {
        e.preventDefault();
        closePreview();
        return;
      }
      if (e.key === " ") {
        const t = e.target as HTMLElement;
        if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
        if (t.tagName === "BUTTON") return;
        e.preventDefault();
        previewPlaying = !previewPlaying;
        previewPlayPause.textContent = previewPlaying ? "Pause" : "Play";
        return;
      }
    }

    if (!els.cullPanel.classList.contains("hidden") && frames.length) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        focusedIdx = (focusedIdx + 1) % frames.length;
        renderTiles();
        els.spriteGrid.children[focusedIdx]?.scrollIntoView({ block: "nearest", inline: "nearest" });
        (els.spriteGrid.children[focusedIdx] as HTMLButtonElement | undefined)?.focus({
          preventScroll: true,
        });
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        focusedIdx = (focusedIdx - 1 + frames.length) % frames.length;
        renderTiles();
        els.spriteGrid.children[focusedIdx]?.scrollIntoView({ block: "nearest", inline: "nearest" });
        (els.spriteGrid.children[focusedIdx] as HTMLButtonElement | undefined)?.focus({
          preventScroll: true,
        });
      } else if (e.key === " " || e.key === "Delete") {
        const t = e.target as HTMLElement;
        if (t.tagName === "INPUT") return;
        e.preventDefault();
        removed[focusedIdx] = !removed[focusedIdx];
        renderTiles();
        updateStats();
      } else if (e.key === "Enter" && !els.exportBtn.disabled) {
        const t = e.target as HTMLElement;
        if (t === els.sheetName || t === els.exportBtn) {
          e.preventDefault();
          els.exportBtn.click();
        }
      }
    }
  });
}

main();
