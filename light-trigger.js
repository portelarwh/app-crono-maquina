/* =========================================================
   LIGHT TRIGGER v2.2 — câmera + auto-start + descartar 1ª
   • flash  — pico de luminância (LED, estroboscópio)
   • motion — diferença entre frames (peça passando, visor)
   • color  — alternância de zona de cor (verde ↔ vermelho)
   • change — variação de cor/brilho vs baseline (contador)
   ========================================================= */
(function () {
    'use strict';

    const STORAGE_KEY = 'lightTriggerCfg';

    // Limiares por nível 1–10 para cada modo
    const SENS_FLASH     = [55, 42, 32, 24, 18, 13, 9, 6, 3, 1];
    const SENS_MOTION    = [0.18, 0.14, 0.10, 0.075, 0.055, 0.04, 0.025, 0.015, 0.008, 0.004];
    const SENS_COLOR     = [80, 62, 48, 36, 26, 18, 12, 8, 5, 2];
    const SENS_CHANGE    = [60, 45, 33, 23, 16, 11, 7, 4, 2.5, 1.5];
    // Limiar Manhattan por pixel no modo motion — escala com sensibilidade para detectar
    // bordas sutis na entrada do ROI: sens=1→50 (exige mudança grande), sens=10→12 (detecta 4 unid/canal)
    const SENS_PIXEL_THR = [50, 45, 40, 35, 30, 25, 20, 18, 15, 12];

    const MODES = ['flash', 'motion', 'color', 'change'];
    // Defaults por modo — motion sobe (7) porque a faixa de cruzamento é estreita; color e change ficam neutros (5).
    const SENS_BY_MODE_DEFAULT = { flash: 5, motion: 7, color: 5, change: 5 };
    const CFG_DEFAULT = { flashesPerLap: 1, sensLevel: 5, cooldownMs: 1100, mode: 'flash', autoStart: false, discardFirst: false, grayscale: false, binaryMode: false, binaryThr: 160, minCycleMs: 0, zoom: 1, sensByMode: Object.assign({}, SENS_BY_MODE_DEFAULT), camCalib: {}, motionBg: true };

    let cfg = Object.assign({}, CFG_DEFAULT);
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        cfg = Object.assign(cfg, saved);
        if (!cfg.sensLevel && cfg.threshold) {
            const idx = SENS_FLASH.reduce((best, t, i) =>
                Math.abs(t - cfg.threshold) < Math.abs(SENS_FLASH[best] - cfg.threshold) ? i : best, 0);
            cfg.sensLevel = idx + 1;
            delete cfg.threshold;
        }
        // Migração escala antiga 1–5 → 1–10: só para configs salvas antes de sensByMode existir,
        // senão níveis 1–5 legítimos seriam re-migrados (dobrados) a cada carregamento.
        if (saved.sensByMode === undefined && cfg.sensLevel >= 1 && cfg.sensLevel <= 5 && Number.isInteger(cfg.sensLevel)) {
            cfg.sensLevel = cfg.sensLevel * 2 - 1;
        }
        if (!MODES.includes(cfg.mode)) cfg.mode = 'flash';
        if (!Number.isInteger(cfg.zoom) || cfg.zoom < 1 || cfg.zoom > 3) cfg.zoom = 1;
        // Migração: garante sensByMode populado e consistente com sensLevel atual.
        cfg.sensByMode = Object.assign({}, SENS_BY_MODE_DEFAULT, cfg.sensByMode || {});
        MODES.forEach(m => {
            const v = cfg.sensByMode[m];
            if (!Number.isInteger(v) || v < 1 || v > 10) cfg.sensByMode[m] = SENS_BY_MODE_DEFAULT[m];
        });
        cfg.sensByMode[cfg.mode] = cfg.sensLevel;
        cfg.camCalib = (cfg.camCalib && typeof cfg.camCalib === 'object') ? cfg.camCalib : {};
    } catch (_) {}

    function saveCfg() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch (_) {}
    }

    // ---------- estado interno ----------
    const SAMPLE_W = 32;
    const SAMPLE_H = 32;

    let stream         = null;
    let video          = null;
    let cvs            = null;
    let ctx            = null;
    let rafId          = null;
    let prevLum        = -1;
    let lumHistory     = [];
    let changeBaseline = null;
    let prevPixels     = null;
    let prevZone       = null;
    let onCooldown     = false;
    let cooldownTimer  = null;
    let isStarting     = false; // evita 2 getUserMedia simultâneos (toque duplo durante o pedido de permissão)
    let isActive       = false;
    let flashCount     = 0;
    let lastLapTs      = 0;
    let isArmed        = false;
    let discardNext    = false;
    let fromSensor     = false;
    // Anti-falso-positivo no motion: warm-up descarta artefatos iniciais; streak exige frames consecutivos quando borderline.
    let warmupUntil    = 0;
    let motionStreak   = 0;
    let prevLumGlobal  = -1; // luminância do frame INTEIRO (não-mascarado) — detecta auto-exposição/AWB
    // Fundo de referência: snapshot da cena vazia. Detecção compara o frame atual com este
    // fundo (subtração de fundo) em vez de comparar frame-a-frame — mais robusto p/ objeto cruzando.
    let bgReference  = null;   // Uint8ClampedArray do frame processado (cena vazia)
    let captureBgNext = false; // pedido de captura do fundo no próximo frame estável
    let bgArmed      = true;   // exige que o objeto saia (frac baixa) antes de novo disparo
    const WARMUP_MS            = 700;
    const START_WARMUP_MS      = 1500; // ao abrir a câmera o AE/AWB leva mais tempo para estabilizar
    const BG_ADAPT_ALPHA       = 0.05; // acompanha deriva lenta de iluminação no fundo quando a faixa está vazia
    const ANALYSIS_INTERVAL_MS = 45;   // ~22 Hz — limita CPU sem prejudicar detecção
    let lastAnalysisTs         = 0;
    const MOTION_MIN_FRAMES = 2;
    const MOTION_STRONG_MULT = 2.0; // se sinal ≥ 2× threshold, dispara em 1 frame (cruzamento claro)

    // Controles de calibração de câmera — apenas os suportados pelo dispositivo são exibidos
    const CALIB_DEFS = [
        { key: 'ev',         cap: 'exposureCompensation', label: 'EV (exposição)',  step: 0.25, fmt: v => (v >= 0 ? '+' : '') + Number(v).toFixed(2), color: '#8e44ad' },
        { key: 'brightness', cap: 'brightness',           label: 'Brilho',          step: 1,    fmt: v => Math.round(v),                                color: '#e67e22' },
        { key: 'contrast',   cap: 'contrast',             label: 'Contraste',       step: 1,    fmt: v => Math.round(v),                                color: '#2980b9' },
        { key: 'sharpness',  cap: 'sharpness',            label: 'Nitidez',         step: 1,    fmt: v => Math.round(v),                                color: '#27ae60' },
    ];

    // preview ao vivo
    let previewVideo    = null;
    let previewWrap     = null;
    let previewOpen     = true;
    let calibPanelOpen  = false;

    // lanterna
    let torchOn        = false;
    let torchSupported = false;

    // foco
    let focusLocked    = false;
    let focusSupported = false;

    // exposição (trava AE/AWB por hardware)
    let exposureLocked    = false;
    let exposureSupported = false;

    // zoom (nativo da câmera quando suportado, com fallback digital via CSS+crop)
    let digitalZoomActive = false;

    // ROI — modo retângulo
    let roi       = { x: 0, y: 0, w: 1, h: 1 };
    let roiMode   = 'idle';   // 'idle'|'drawing'|'moving'|'resize-tl'|'resize-tr'|'resize-bl'|'resize-br'
    let roiStart  = null;
    let roiAnchor = null;
    let roiSnap   = null;

    // ROI — modo linha
    let roiType       = 'rect';   // 'rect' | 'line'
    let roiLine       = { pos: 0.5, dir: 'vertical', activeSide: 'right' };
    let lineMode      = 'idle';   // 'idle' | 'dragging' | 'flip'
    let lineDragStart = null;

    // ---------- elementos DOM ----------
    let btnSensor, sensorIndicator, sensorBarFill;
    let sensorCountEl, sensorFplEl, sensorFplLabel;
    let btnFplMinus, btnFplPlus;
    let btnSensMinus, btnSensPlus, sensorSensLabel;
    let sensorOutlierInput;
    let modeBtns = [];
    let btnLap, btnStart;
    let btnAutoStart, btnDiscardFirst, armedLabel;

    // Faixa estreita centrada na linha: somente pixels DENTRO desta faixa contam para a detecção.
    // Largura total ~8 px (4 de cada lado) em frame 32×32 ≈ 25% — só motion que atravessa a linha dispara.
    const LINE_BAND_HALF = 4;
    // Limiar de luminância global (frame inteiro) — acima disso assumimos auto-exposição/AWB e suprimimos detecção.
    const GLOBAL_LUM_SHIFT_MAX = 4.0;

    // ---------- contagem de pixels ativos (consistência entre os 3 modos de ROI) ----------
    function getActivePixelCount() {
        if (roiType !== 'line') return SAMPLE_W * SAMPLE_H;
        const isVert = roiLine.dir === 'vertical';
        const len    = isVert ? SAMPLE_W : SAMPLE_H;
        const cut    = Math.round(roiLine.pos * len);
        const lo     = Math.max(0, cut - LINE_BAND_HALF);
        const hi     = Math.min(len, cut + LINE_BAND_HALF);
        const bandW  = Math.max(1, hi - lo);
        return isVert ? bandW * SAMPLE_H : SAMPLE_W * bandW;
    }

    // ---------- análise de luminância média (dividida por pixels ativos) ----------
    function avgLuminance(d, n) {
        let s = 0;
        for (let i = 0; i < d.length; i += 4) {
            s += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        }
        return s / n;
    }

    // ---------- média RGB por canal ----------
    function avgRGB(d, n) {
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i+1]; b += d[i+2]; }
        return { r: r/n, g: g/n, b: b/n };
    }
    function rgbDist(a, b) {
        const dr = a.r-b.r, dg = a.g-b.g, db = a.b-b.b;
        return Math.sqrt(dr*dr + dg*dg + db*db);
    }

    // ---------- região visível do frame sob "object-fit:cover" ----------
    // O vídeo é exibido com object-fit:cover dentro de uma caixa de proporção dispW:dispH.
    // Isto recorta o frame bruto. Para que o quadrante azul (overlay) corresponda EXATAMENTE
    // ao que o sensor amostra, calculamos qual sub-retângulo do frame bruto está visível.
    function coverVisibleRect(vW, vH, dispW, dispH) {
        const videoAR = vW / vH;
        const dispAR  = (dispW || 4) / (dispH || 3);
        if (videoAR > dispAR) {            // vídeo mais largo → corta laterais
            const visW = vH * dispAR;
            return { x: (vW - visW) / 2, y: 0, w: visW, h: vH };
        }
        const visH = vW / dispAR;          // vídeo mais alto → corta topo/base
        return { x: 0, y: (vH - visH) / 2, w: vW, h: visH };
    }

    // ---------- fração de pixels que diferem do FUNDO de referência ----------
    function bgDiffFraction(d, n) {
        if (!bgReference || bgReference.length !== d.length) return 0;
        const pixThr = SENS_PIXEL_THR[(cfg.sensLevel || 5) - 1];
        let changed = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (Math.abs(d[i] - bgReference[i]) + Math.abs(d[i+1] - bgReference[i+1]) + Math.abs(d[i+2] - bgReference[i+2]) > pixThr) {
                changed++;
            }
        }
        return changed / n;
    }

    // ---------- fração de pixels ativos que mudaram vs frame anterior ----------
    function motionFraction(d, n) {
        if (!prevPixels) return 0;
        const pixThr = SENS_PIXEL_THR[(cfg.sensLevel || 5) - 1];
        let changed = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (Math.abs(d[i] - prevPixels[i]) + Math.abs(d[i+1] - prevPixels[i+1]) + Math.abs(d[i+2] - prevPixels[i+2]) > pixThr) {
                changed++;
            }
        }
        return changed / n;
    }

    // ---------- classifica zona de cor dominante ----------
    function detectColorZone(d, n) {
        let rSum = 0, gSum = 0;
        for (let i = 0; i < d.length; i += 4) { rSum += d[i]; gSum += d[i+1]; }
        const gap  = SENS_COLOR[(cfg.sensLevel || 5) - 1];
        const rAvg = rSum / n, gAvg = gSum / n;
        if (rAvg - gAvg > gap) return 'red';
        if (gAvg - rAvg > gap) return 'green';
        return 'neutral';
    }

    // ---------- máscara de linha: mantém SOMENTE pixels da faixa ao redor da linha ----------
    // Tudo fora da faixa é zerado — atividade longe da linha é ignorada. Só conta cruzamento.
    function applyLineMask(d) {
        const isVert = roiLine.dir === 'vertical';
        const len    = isVert ? SAMPLE_W : SAMPLE_H;
        const cut    = Math.round(roiLine.pos * len);
        const lo     = Math.max(0, cut - LINE_BAND_HALF);
        const hi     = Math.min(len, cut + LINE_BAND_HALF);
        for (let row = 0; row < SAMPLE_H; row++) {
            for (let col = 0; col < SAMPLE_W; col++) {
                const coord  = isVert ? col : row;
                const inBand = coord >= lo && coord < hi;
                if (!inBand) {
                    const i = (row * SAMPLE_W + col) * 4;
                    d[i] = d[i+1] = d[i+2] = 0;
                }
            }
        }
    }

    // ---------- converte frame para escala de cinza ----------
    function applyGrayscale(d) {
        for (let i = 0; i < d.length; i += 4) {
            const g = Math.round(d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114);
            d[i] = d[i+1] = d[i+2] = g;
        }
    }

    // ---------- brilho e contraste por software sobre os pixels do canvas ----------
    function applySoftCalib(d, bright, contrast) {
        for (let i = 0; i < d.length; i += 4) {
            for (let c = 0; c < 3; c++) {
                let v = (d[i + c] - 128) * contrast + 128 + bright;
                d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
            }
        }
    }

    // ---------- máscara binária (silhueta): pixel ≥ thr → branco, < thr → preto ----------
    // Elimina cinzas ambíguos; o preview mostra a silhueta exata que o sensor detecta.
    function applyBinaryThreshold(d, thr) {
        for (let i = 0; i < d.length; i += 4) {
            const g = Math.round(d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114);
            const v = g >= thr ? 255 : 0;
            d[i] = d[i+1] = d[i+2] = v;
        }
    }

    // ---------- atualiza display do contador ----------
    function updateCountDisplay() {
        if (!sensorCountEl || !sensorFplEl) return;
        sensorCountEl.textContent = flashCount;
        sensorFplEl.textContent   = cfg.flashesPerLap;
        const pct = cfg.flashesPerLap > 1 ? flashCount / cfg.flashesPerLap : 0;
        sensorCountEl.style.color = pct > 0 ? 'var(--yellow)' : 'var(--text-muted)';
    }

    // ---------- atualiza UI de armado ----------
    function updateArmedUI() {
        if (!sensorIndicator) return;
        sensorIndicator.classList.toggle('sensor-armed', isArmed);
        if (armedLabel) armedLabel.style.display = isArmed ? 'inline' : 'none';
    }

    // ---------- aplica estado dos botões de opção ----------
    function applyOptionButtons() {
        if (btnAutoStart)    btnAutoStart.classList.toggle('active', cfg.autoStart);
        if (btnDiscardFirst) btnDiscardFirst.classList.toggle('active', cfg.discardFirst);
    }

    // ---------- dispara evento detectado ----------
    function triggerEvent() {
        // bloqueia ao vivo qualquer disparo abaixo do Outlier (cronômetro segue rodando)
        if (cfg.minCycleMs > 0 && lastLapTs > 0 && Date.now() - lastLapTs < cfg.minCycleMs) return;

        if (isArmed) {
            isArmed = false;
            prevLum = -1; lumHistory = []; prevPixels = null; prevZone = null; flashCount = 0;
            lastLapTs = Date.now();
            updateArmedUI();
            updateCountDisplay();
            if (btnStart && !btnStart.disabled) {
                if (cfg.discardFirst) discardNext = true;
                fromSensor = true;
                btnStart.click();
                fromSensor = false;
            }
            return;
        }

        if (discardNext) {
            discardNext = false;
            flashCount  = 0;
            lastLapTs   = Date.now();
            updateCountDisplay();
            if (sensorIndicator) {
                sensorIndicator.classList.add('sensor-flash');
                setTimeout(() => sensorIndicator.classList.remove('sensor-flash'), 220);
            }
            return;
        }

        flashCount++;
        updateCountDisplay();
        if (sensorIndicator) {
            sensorIndicator.classList.add('sensor-flash');
            setTimeout(() => sensorIndicator.classList.remove('sensor-flash'), 220);
        }
        if (flashCount >= cfg.flashesPerLap) {
            flashCount = 0;
            lastLapTs  = Date.now();
            updateCountDisplay();
            if (typeof window.recordLapFromSensor === 'function') window.recordLapFromSensor();
        }
    }

    // ---------- loop de análise frame-a-frame ----------
    function analyseFrame(ts) {
        if (!isActive) return;
        rafId = requestAnimationFrame(analyseFrame);
        if (!video || video.readyState < 2) return;
        if (ts - lastAnalysisTs < ANALYSIS_INTERVAL_MS) return;
        lastAnalysisTs = ts;
        // Uma exceção pontual (frame inválido, canvas indisponível) não pode derrubar o sensor.
        try { processFrame(); } catch (err) { console.warn('[LightTrigger] frame ignorado:', err); }
    }

    function processFrame() {

        const vW = video.videoWidth  || SAMPLE_W;
        const vH = video.videoHeight || SAMPLE_H;

        // Sub-retângulo do frame bruto que está realmente visível sob object-fit:cover —
        // garante que o sensor amostre exatamente o que aparece no quadrante azul.
        const ov    = document.getElementById('ltRoiOverlay');
        const dispW = ov ? (ov.offsetWidth  || 4) : 4;
        const dispH = ov ? (ov.offsetHeight || 3) : 3;
        const vis   = coverVisibleRect(vW, vH, dispW, dispH);

        // zoom digital: encolhe a região visível ao redor do centro
        const z   = digitalZoomActive ? (cfg.zoom || 1) : 1;
        const zW  = vis.w / z, zH = vis.h / z;
        const zX  = vis.x + (vis.w - zW) / 2;
        const zY  = vis.y + (vis.h - zH) / 2;

        if (roiType === 'rect') {
            ctx.drawImage(video,
                Math.round(zX + roi.x * zW), Math.round(zY + roi.y * zH),
                Math.max(1, Math.round(roi.w * zW)), Math.max(1, Math.round(roi.h * zH)),
                0, 0, SAMPLE_W, SAMPLE_H);
        } else {
            ctx.drawImage(video, zX, zY, zW, zH, 0, 0, SAMPLE_W, SAMPLE_H);
        }

        const imgData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
        const d       = imgData.data;

        // Ajuste de brilho/contraste por software (constante por frame — não interfere na detecção de AE)
        const _sBright   = cfg.camCalib?.softBright   ?? 0;
        const _sContrast = cfg.camCalib?.softContrast ?? 1.0;
        if (_sBright !== 0 || _sContrast !== 1.0) applySoftCalib(d, _sBright, _sContrast);

        // Luminância do FRAME INTEIRO (antes do mask) — detecta mudança global de exposição/WB
        const lumGlobalNow = avgLuminance(d, SAMPLE_W * SAMPLE_H);
        const globalShift  = (prevLumGlobal >= 0) ? Math.abs(lumGlobalNow - prevLumGlobal) : 0;

        // pré-processamento: linha → binarização ou cinza
        if (roiType === 'line') applyLineMask(d);
        // Máscara binária: converte tudo em preto/branco puro via threshold.
        // Não aplica no modo 'color' pois precisa de info R/G para detectar zonas de cor.
        if (cfg.binaryMode && cfg.mode !== 'color') {
            applyBinaryThreshold(d, Number.isFinite(cfg.binaryThr) ? cfg.binaryThr : 160);
        } else if (cfg.grayscale && cfg.mode !== 'color') {
            // cinza zera a diferença R/G — no modo cor nunca haveria detecção
            applyGrayscale(d);
        }

        // devolve os pixels processados ao canvas (para preview)
        ctx.putImageData(imgData, 0, 0);

        // captura do fundo de referência (após warm-up, com a cena estável/vazia)
        if (captureBgNext && Date.now() >= warmupUntil) {
            bgReference   = new Uint8ClampedArray(d);
            captureBgNext = false;
            bgArmed       = true;
            updateBgBtn();
        }

        const n    = getActivePixelCount();
        const lum  = avgLuminance(d, n);
        const sens = (cfg.sensLevel || 5) - 1;

        let changeRGB = null;
        if (cfg.mode === 'flash') {
            lumHistory.push(lum);
            if (lumHistory.length > 8) lumHistory.shift();
        } else if (cfg.mode === 'change') {
            changeRGB = avgRGB(d, n);
            if (changeBaseline === null) {
                changeBaseline = { ...changeRGB };
            } else {
                const alpha = onCooldown ? 0.25 : 0.03;
                changeBaseline.r += (changeRGB.r - changeBaseline.r) * alpha;
                changeBaseline.g += (changeRGB.g - changeBaseline.g) * alpha;
                changeBaseline.b += (changeRGB.b - changeBaseline.b) * alpha;
            }
        }

        // Em motion: usa subtração de fundo quando há referência (mais robusto), senão frame-a-frame.
        const usingBg    = cfg.motionBg && !!bgReference;
        const motionFrac = cfg.mode === 'motion'
            ? (usingBg ? bgDiffFraction(d, n) : motionFraction(d, n))
            : 0;

        if (sensorBarFill) {
            if (cfg.mode === 'motion') {
                sensorBarFill.style.width = Math.min(100, motionFrac * 500).toFixed(1) + '%';
                sensorBarFill.dataset.zone = '';
            } else if (cfg.mode === 'color') {
                const zone = detectColorZone(d, n);
                sensorBarFill.style.width = zone !== 'neutral' ? '100%' : '30%';
                sensorBarFill.dataset.zone = zone;
            } else if (cfg.mode === 'change') {
                const dist = (changeRGB && changeBaseline) ? rgbDist(changeRGB, changeBaseline) : 0;
                sensorBarFill.style.width = Math.min(100, (dist / (SENS_CHANGE[sens] || 1)) * 100).toFixed(1) + '%';
                sensorBarFill.dataset.zone = '';
            } else {
                const hist  = lumHistory.length > 1 ? lumHistory.slice(0, -1) : [lum];
                const delta = Math.max(0, lum - Math.min(...hist));
                sensorBarFill.style.width = Math.min(100, (delta / (SENS_FLASH[sens] || 1)) * 100).toFixed(1) + '%';
                sensorBarFill.dataset.zone = '';
            }
        }

        // Warm-up vale para TODOS os modos: logo após abrir a câmera, ligar lanterna,
        // mudar zoom/alvo etc. o AE/AWB ainda está ajustando e o salto de brilho/cor
        // seria lido como evento (volta fantasma). Durante o warm-up só acompanhamos a cena.
        const warming = Date.now() < warmupUntil;
        if (warming) {
            motionStreak = 0;
            if (cfg.mode === 'change' && changeRGB) changeBaseline = { ...changeRGB };
            if (cfg.mode === 'color') {
                const zone = detectColorZone(d, n);
                if (zone !== 'neutral') prevZone = zone;
            }
        }

        if (!onCooldown && !warming) {
            let detected = false;

            if (cfg.mode === 'flash') {
                const hist     = lumHistory.length > 1 ? lumHistory.slice(0, -1) : [lum];
                const baseline = Math.min(...hist);
                if (prevLum >= 0 && lum - baseline >= SENS_FLASH[sens]) detected = true;

            } else if (cfg.mode === 'motion') {
                const thr = SENS_MOTION[sens];
                if (usingBg) {
                    // Subtração de fundo: dispara quando o objeto (≠ fundo) ocupa a faixa.
                    // Re-arma só quando a faixa volta ao fundo — 1 disparo por cruzamento.
                    if (motionFrac < thr * 0.5) bgArmed = true;
                    if (bgArmed && motionFrac >= thr) { detected = true; bgArmed = false; }
                } else if (globalShift > GLOBAL_LUM_SHIFT_MAX) {
                    // câmera ajustou exposição/WB — frame inteiro mudou: ignore para não disparar falsamente
                    motionStreak = 0;
                } else if (prevPixels) {
                    const frac = motionFrac;
                    if (frac >= thr * MOTION_STRONG_MULT) {
                        detected = true; motionStreak = 0;          // sinal forte: cruzamento claro, dispara já
                    } else if (frac >= thr) {
                        motionStreak++;
                        if (motionStreak >= MOTION_MIN_FRAMES) { detected = true; motionStreak = 0; }
                    } else {
                        motionStreak = 0;
                    }
                }

            } else if (cfg.mode === 'color') {
                const zone = detectColorZone(d, n);
                if (zone !== 'neutral' && prevZone && zone !== prevZone) detected = true;
                if (zone !== 'neutral') prevZone = zone;

            } else if (cfg.mode === 'change') {
                if (changeRGB && changeBaseline && rgbDist(changeRGB, changeBaseline) >= SENS_CHANGE[sens]) detected = true;
            }

            if (detected) {
                if (cfg.mode === 'flash')  lumHistory = [lum];
                if (cfg.mode === 'change') changeBaseline = null;
                onCooldown = true;
                triggerEvent();
                if (cooldownTimer) clearTimeout(cooldownTimer);
                cooldownTimer = setTimeout(() => {
                    cooldownTimer = null;
                    onCooldown   = false;
                    // ao sair do cooldown, descarta o frame anterior para evitar diff contra um baseline desatualizado
                    prevPixels   = null;
                    motionStreak = 0;
                }, cfg.cooldownMs);
            }
        }

        // Fundo adaptativo: com a faixa vazia, acompanha devagar a deriva de iluminação
        // (luz do dia, lâmpada aquecendo). Sem isto o fundo "envelhece", a fração fica
        // acima do limiar para sempre e o sensor para de contar sem aviso.
        if (usingBg && !warming && bgReference && bgReference.length === d.length &&
            motionFrac < SENS_MOTION[sens] * 0.5) {
            for (let i = 0; i < d.length; i++) {
                bgReference[i] += (d[i] - bgReference[i]) * BG_ADAPT_ALPHA;
            }
        }

        prevLum       = lum;
        prevLumGlobal = lumGlobalNow;
        prevPixels    = new Uint8ClampedArray(d);
        updatePreviewCanvas();
    }

    // ---------- ROI overlay e drag ----------
    const HANDLE_R  = 10;
    const HANDLE_SZ = 9;
    const CURSORS   = { 'idle':'crosshair', 'drawing':'crosshair', 'moving':'move',
                        'resize-tl':'nwse-resize', 'resize-br':'nwse-resize',
                        'resize-tr':'nesw-resize',  'resize-bl':'nesw-resize' };

    function roiHitTest(nx, ny, W, H) {
        const full = roi.x === 0 && roi.y === 0 && roi.w === 1 && roi.h === 1;
        if (full) return 'drawing';
        const hx = HANDLE_R / W, hy = HANDLE_R / H;
        const corners = [
            ['resize-tl', roi.x,         roi.y        ],
            ['resize-tr', roi.x + roi.w, roi.y        ],
            ['resize-bl', roi.x,         roi.y + roi.h],
            ['resize-br', roi.x + roi.w, roi.y + roi.h],
        ];
        for (const [name, cx, cy] of corners) {
            if (Math.abs(nx - cx) < hx && Math.abs(ny - cy) < hy) return name;
        }
        if (nx > roi.x && nx < roi.x + roi.w && ny > roi.y && ny < roi.y + roi.h) return 'moving';
        return 'drawing';
    }

    function drawLineOverlay(cx, W, H) {
        const isVert = roiLine.dir === 'vertical';
        const lp     = roiLine.pos;
        const active = roiLine.activeSide;

        // shade fora da faixa de cruzamento (apenas a faixa fica "ativa")
        const sampleLen = isVert ? SAMPLE_W : SAMPLE_H;
        const bandFrac  = LINE_BAND_HALF / sampleLen;
        cx.fillStyle = 'rgba(0,0,0,0.42)';
        if (isVert) {
            const bandLo = Math.max(0, (lp - bandFrac) * W);
            const bandHi = Math.min(W, (lp + bandFrac) * W);
            cx.fillRect(0, 0, bandLo, H);
            cx.fillRect(bandHi, 0, W - bandHi, H);
        } else {
            const bandLo = Math.max(0, (lp - bandFrac) * H);
            const bandHi = Math.min(H, (lp + bandFrac) * H);
            cx.fillRect(0, 0, W, bandLo);
            cx.fillRect(0, bandHi, W, H - bandHi);
        }

        // dashed red line
        cx.strokeStyle = '#ff4444';
        cx.lineWidth   = 2;
        cx.setLineDash([6, 4]);
        cx.beginPath();
        if (isVert) { cx.moveTo(lp * W, 0); cx.lineTo(lp * W, H); }
        else        { cx.moveTo(0, lp * H); cx.lineTo(W, lp * H); }
        cx.stroke();
        cx.setLineDash([]);

        // arrow indicando o lado "preferido" (orientação) — apenas dica visual
        cx.fillStyle    = 'rgba(255,100,100,0.9)';
        cx.font         = 'bold 13px sans-serif';
        cx.textAlign    = 'center';
        cx.textBaseline = 'middle';
        if (isVert) {
            const ax = active === 'right' ? lp * W + (1 - lp) * W * 0.55 : lp * W * 0.45;
            cx.fillText(active === 'right' ? '►' : '◄', ax, H / 2);
        } else {
            const ay = active === 'bottom' ? lp * H + (1 - lp) * H * 0.55 : lp * H * 0.45;
            cx.fillText(active === 'bottom' ? '▼' : '▲', W / 2, ay);
        }

        // hint
        cx.fillStyle    = 'rgba(255,255,255,0.45)';
        cx.font         = 'bold 8px sans-serif';
        cx.textAlign    = 'center';
        cx.textBaseline = 'alphabetic';
        cx.fillText('arraste a linha · só conta o que cruzar', W / 2, H - 5);
    }

    function drawRoiOverlay() {
        const oc = document.getElementById('ltRoiOverlay');
        if (!oc) return;
        if (oc.width !== oc.offsetWidth || oc.height !== oc.offsetHeight) {
            oc.width  = oc.offsetWidth  || 1;
            oc.height = oc.offsetHeight || 1;
        }
        const W = oc.width, H = oc.height;
        const cx = oc.getContext('2d');
        cx.clearRect(0, 0, W, H);

        if (roiType === 'line') {
            drawLineOverlay(cx, W, H);
            const btn = document.getElementById('btnLtRoiReset');
            if (btn) btn.style.display = '';
            return;
        }

        // rect mode
        const full = roi.x === 0 && roi.y === 0 && roi.w === 1 && roi.h === 1;

        if (!full) {
            cx.fillStyle = 'rgba(0,0,0,0.52)';
            cx.fillRect(0, 0, W, H);
            cx.clearRect(roi.x * W, roi.y * H, roi.w * W, roi.h * H);
        }

        cx.strokeStyle = full ? 'rgba(0,229,255,0.22)' : '#00e5ff';
        cx.lineWidth   = 2;
        cx.strokeRect(roi.x * W + 1, roi.y * H + 1, roi.w * W - 2, roi.h * H - 2);

        if (!full) {
            const hs = HANDLE_SZ;
            cx.fillStyle   = '#00e5ff';
            cx.shadowColor = 'rgba(0,0,0,0.6)'; cx.shadowBlur = 3;
            [ [roi.x * W,              roi.y * H             ],
              [roi.x * W + roi.w * W,  roi.y * H             ],
              [roi.x * W,              roi.y * H + roi.h * H ],
              [roi.x * W + roi.w * W,  roi.y * H + roi.h * H] ]
            .forEach(([px, py]) => cx.fillRect(px - hs/2, py - hs/2, hs, hs));
            cx.shadowBlur = 0;

            cx.fillStyle    = 'rgba(0,229,255,0.35)';
            cx.font         = `${Math.max(10, Math.min(16, roi.w * W * 0.25))}px sans-serif`;
            cx.textAlign    = 'center'; cx.textBaseline = 'middle';
            cx.fillText('✥', (roi.x + roi.w / 2) * W, (roi.y + roi.h / 2) * H);

            if (roi.w > 0.08 && roi.h > 0.05) {
                const rRaw      = roi.w / roi.h;
                const ratioText = rRaw >= 1 ? `${rRaw.toFixed(1)}:1` : `1:${(1/rRaw).toFixed(1)}`;
                cx.fillStyle    = 'rgba(0,229,255,0.75)';
                cx.font         = 'bold 9px monospace';
                cx.textAlign    = 'right'; cx.textBaseline = 'top';
                cx.fillText(ratioText, (roi.x + roi.w) * W - 4, roi.y * H + 4);
            }
        }

        if (full) {
            cx.fillStyle    = 'rgba(255,255,255,0.52)';
            cx.font         = 'bold 9px sans-serif';
            cx.textAlign    = 'center'; cx.textBaseline = 'alphabetic';
            cx.fillText('arraste para definir alvo', W / 2, H - 6);
        }

        const btn = document.getElementById('btnLtRoiReset');
        if (btn) btn.style.display = full ? 'none' : '';
    }

    function setupRoiDrag(overlayCanvas) {
        function pos(e) {
            const r = overlayCanvas.getBoundingClientRect();
            const p = e.touches ? e.touches[0] : e;
            return {
                x: Math.max(0, Math.min(1, (p.clientX - r.left) / r.width)),
                y: Math.max(0, Math.min(1, (p.clientY - r.top)  / r.height))
            };
        }
        function setCursor(mode) {
            overlayCanvas.style.cursor = CURSORS[mode] || 'crosshair';
        }

        overlayCanvas.addEventListener('pointermove', e => {
            const cur = pos(e);

            if (roiType === 'line') {
                if (lineMode === 'dragging') {
                    roiLine.pos = roiLine.dir === 'vertical'
                        ? Math.max(0.05, Math.min(0.95, cur.x))
                        : Math.max(0.05, Math.min(0.95, cur.y));
                    resetDetectionAfterCamChange(); // linha mudou de lugar — referências antigas não valem
                    drawRoiOverlay();
                }
                return;
            }

            if (roiMode === 'idle') {
                setCursor(roiHitTest(cur.x, cur.y, overlayCanvas.offsetWidth, overlayCanvas.offsetHeight));
                return;
            }
            if (roiMode === 'drawing') {
                roi.x = Math.min(roiStart.x, cur.x);
                roi.y = Math.min(roiStart.y, cur.y);
                roi.w = Math.abs(cur.x - roiStart.x);
                roi.h = Math.abs(cur.y - roiStart.y);
            } else if (roiMode === 'moving') {
                const dx = cur.x - roiStart.x, dy = cur.y - roiStart.y;
                roi.x = Math.max(0, Math.min(1 - roiSnap.w, roiSnap.x + dx));
                roi.y = Math.max(0, Math.min(1 - roiSnap.h, roiSnap.y + dy));
                roi.w = roiSnap.w; roi.h = roiSnap.h;
            } else if (roiMode.startsWith('resize-')) {
                const dxRaw = cur.x - roiAnchor.x;
                const dyRaw = cur.y - roiAnchor.y;
                const AR    = (roiSnap && roiSnap.h > 0.001) ? roiSnap.w / roiSnap.h : 1;
                const wByX  = Math.abs(dxRaw);
                const wByY  = Math.abs(dyRaw) * AR;
                const newW  = Math.max(0.04, wByX > wByY ? wByX : wByY);
                const newH  = newW / AR;
                const x1    = dxRaw >= 0 ? roiAnchor.x : roiAnchor.x - newW;
                const y1    = dyRaw >= 0 ? roiAnchor.y : roiAnchor.y - newH;
                roi.x = Math.max(0, Math.min(1 - 0.04, x1));
                roi.y = Math.max(0, Math.min(1 - 0.04, y1));
                roi.w = Math.min(newW, 1 - roi.x);
                roi.h = Math.min(roi.w / AR, 1 - roi.y);
            }
            // alvo mudou — o frame anterior/fundo eram de outra região e gerariam disparo falso
            resetDetectionAfterCamChange();
            drawRoiOverlay();
        });

        overlayCanvas.addEventListener('pointerdown', e => {
            e.preventDefault();
            const p = pos(e);

            if (roiType === 'line') {
                const isVert     = roiLine.dir === 'vertical';
                const linePixPos = isVert
                    ? roiLine.pos * overlayCanvas.offsetWidth
                    : roiLine.pos * overlayCanvas.offsetHeight;
                const pointerPix = isVert
                    ? p.x * overlayCanvas.offsetWidth
                    : p.y * overlayCanvas.offsetHeight;
                lineMode      = Math.abs(pointerPix - linePixPos) < HANDLE_R * 2.5 ? 'dragging' : 'flip';
                lineDragStart = p;
                overlayCanvas.style.cursor = lineMode === 'dragging'
                    ? (isVert ? 'ew-resize' : 'ns-resize')
                    : 'pointer';
                overlayCanvas.setPointerCapture(e.pointerId);
                return;
            }

            const hit = roiHitTest(p.x, p.y, overlayCanvas.offsetWidth, overlayCanvas.offsetHeight);
            roiMode  = hit;
            roiStart = p;
            roiSnap  = { ...roi };
            if (hit.startsWith('resize-')) {
                const ox = { tl: roi.x+roi.w, tr: roi.x, bl: roi.x+roi.w, br: roi.x };
                const oy = { tl: roi.y+roi.h, tr: roi.y+roi.h, bl: roi.y, br: roi.y };
                const k  = hit.slice(7);
                roiAnchor = { x: ox[k], y: oy[k] };
            }
            setCursor(hit);
            overlayCanvas.setPointerCapture(e.pointerId);
        });

        function endPointer() {
            if (roiType === 'line') {
                if (lineMode === 'flip' && lineDragStart) {
                    // set active side to the side that was tapped
                    if (roiLine.dir === 'vertical') {
                        roiLine.activeSide = lineDragStart.x >= roiLine.pos ? 'right' : 'left';
                    } else {
                        roiLine.activeSide = lineDragStart.y >= roiLine.pos ? 'bottom' : 'top';
                    }
                }
                lineMode = 'idle'; lineDragStart = null;
                overlayCanvas.style.cursor = 'crosshair';
                drawRoiOverlay();
                return;
            }

            if (roiMode === 'drawing' && (roi.w < 0.06 || roi.h < 0.06)) {
                roi = { x: 0, y: 0, w: 1, h: 1 };
            }
            const wasEditing = roiMode !== 'idle';
            roiMode = 'idle'; roiStart = null; roiAnchor = null; roiSnap = null;
            if (wasEditing) resetDetectionAfterCamChange();
            drawRoiOverlay();
            setCursor(roiHitTest(0.5, 0.5, overlayCanvas.offsetWidth, overlayCanvas.offsetHeight));
        }
        overlayCanvas.addEventListener('pointerup', endPointer);
        // Toque interrompido (gesto do sistema, rolagem): sem isto o ROI ficava "preso"
        // em modo de edição e seguia o cursor/dedo sem botão pressionado.
        overlayCanvas.addEventListener('pointercancel', endPointer);
    }

    // ---------- constraints da câmera (estado acumulado) ----------
    // applyConstraints() SUBSTITUI todo o conjunto de constraints da track: aplicar
    // torch depois do zoom zerava o zoom, travar exposição apagava a lanterna, e
    // mexer no brilho derrubava tudo. Guardamos o estado aqui e reenviamos sempre a
    // união. Cada propriedade vai num ConstraintSet próprio dentro de `advanced`:
    // o navegador aplica set a set e ignora os que o hardware não suporta — num
    // único set, uma propriedade sem suporte invalidaria todas as outras.
    let camAdvanced = {};

    // Formato de captura pedido no getUserMedia. Reenviado junto de cada ajuste porque
    // applyConstraints também limpa as constraints básicas — sem isto a resolução/fps
    // ficavam sem trava depois do primeiro ajuste de câmera. facingMode fica de fora
    // de propósito: a câmera já foi escolhida, reenviá-lo poderia renegociar o device
    // no meio da medição.
    const VIDEO_BASE = {
        width:     { ideal: 640 },
        height:    { ideal: 480 },
        frameRate: { ideal: 24, max: 30 }
    };

    async function applyCamConstraints(patch) {
        const track = stream?.getVideoTracks?.()[0];
        if (!track) return false;
        Object.assign(camAdvanced, patch);
        const sets = [];
        for (const key in camAdvanced) {
            const v = camAdvanced[key];
            if (v !== null && v !== undefined) sets.push({ [key]: v });
        }
        const req = Object.assign({}, VIDEO_BASE);
        if (sets.length) req.advanced = sets;
        try { await track.applyConstraints(req); return true; }
        catch (_) { return false; }
    }

    // Mudar lanterna/zoom/foco/exposição/brilho altera a imagem inteira. Sem zerar as
    // referências, o frame seguinte parece "movimento" e dispara uma volta fantasma.
    function resetDetectionAfterCamChange() {
        prevPixels    = null;
        prevLum       = -1;
        prevLumGlobal = -1;
        motionStreak  = 0;
        lumHistory    = [];
        changeBaseline = null;
        prevZone      = null;
        warmupUntil   = Date.now() + WARMUP_MS;
        if (bgReference || (cfg.mode === 'motion' && cfg.motionBg)) {
            bgReference   = null;
            bgArmed       = true;
            captureBgNext = (cfg.mode === 'motion' && cfg.motionBg);
            updateBgBtn();
        }
    }

    async function setTorch(on) {
        if (!stream) return;
        const track = stream.getVideoTracks()[0];
        if (!track) return;
        const ok = await applyCamConstraints({ torch: on });
        if (!ok) {
            // hardware recusou — desfaz o estado acumulado para não reenviar torch inválido
            delete camAdvanced.torch;
            return;
        }
        torchOn = on;
        resetDetectionAfterCamChange();
        const btn = document.getElementById('btnLtTorch');
        if (btn) {
            btn.classList.toggle('lt-torch-on', on);
            btn.title       = on ? 'Desligar lanterna' : 'Ligar lanterna';
            btn.textContent = on ? '🔦 acesa' : '🔦 apagada';
        }
    }

    function updateBgBtn() {
        const btn = document.getElementById('btnLtBg');
        if (!btn) return;
        const has = !!bgReference;
        btn.classList.toggle('lt-bg-on', has);
        btn.textContent = has ? '🎯 fundo ✓' : '🎯 fundo';
        btn.title = has
            ? 'Fundo capturado — comparando com a cena vazia. Toque para limpar/recapturar.'
            : 'Capturar fundo de referência (mantenha a cena vazia e toque)';
    }

    // Alguns navegadores reportam capacidades booleanas como array ([false, true])
    function capAllowsTrue(v) { return v === true || (Array.isArray(v) && v.includes(true)); }

    function checkTorchSupport() {
        if (!stream) return false;
        const track = stream.getVideoTracks()[0];
        const caps  = track?.getCapabilities?.() ?? {};
        return capAllowsTrue(caps.torch);
    }

    function checkFocusSupport() {
        if (!stream) return false;
        const track = stream.getVideoTracks()[0];
        const caps  = track?.getCapabilities?.() ?? {};
        // 'single-shot' também trava o foco — exigir só 'manual' escondia o botão
        // em aparelhos onde a trava funciona.
        return Array.isArray(caps.focusMode) &&
               (caps.focusMode.includes('manual') || caps.focusMode.includes('single-shot'));
    }

    async function setFocusLock(lock) {
        if (!stream) return;
        const track = stream.getVideoTracks()[0];
        if (!track) return;
        try {
            if (lock) {
                const caps  = track.getCapabilities?.() ?? {};
                const modes = caps.focusMode || [];
                const mode  = modes.includes('single-shot') ? 'single-shot' : 'manual';
                await applyCamConstraints({ focusMode: mode });
            } else {
                await applyCamConstraints({ focusMode: 'continuous' });
            }
            focusLocked = lock;
            resetDetectionAfterCamChange();
            const btn = document.getElementById('btnLtFocus');
            if (btn) {
                btn.classList.toggle('lt-focus-on', lock);
                btn.title       = lock ? 'Desbloquear foco' : 'Travar foco (evita reajuste ao passar objeto)';
                btn.textContent = lock ? '🔒 foco' : '🔓 foco';
            }
        } catch (_) {}
    }

    function checkExposureSupport() {
        if (!stream) return false;
        const track = stream.getVideoTracks()[0];
        const caps  = track?.getCapabilities?.() ?? {};
        const modes = caps.exposureMode || [];
        return modes.includes('manual') || modes.includes('locked');
    }

    function updateExposureBtn() {
        const btn = document.getElementById('btnLtExposure');
        if (!btn) return;
        btn.classList.toggle('lt-exp-on', exposureLocked);
        btn.title       = exposureLocked ? 'Desbloquear exposição (AE livre)' : 'Travar exposição (evita auto-exposure)';
        btn.textContent = exposureLocked ? '🔒 exp' : '🔓 exp';
    }

    async function setExposureLock(lock) {
        if (!stream) return;
        const track = stream.getVideoTracks()[0];
        if (!track) return;
        try {
            const caps    = track.getCapabilities?.() ?? {};
            const exModes = caps.exposureMode || [];
            const wbModes = caps.whiteBalanceMode || [];
            const adv = {};
            if (exModes.includes('manual'))        adv.exposureMode = lock ? 'manual' : 'continuous';
            else if (exModes.includes('locked'))   adv.exposureMode = lock ? 'locked' : 'continuous';
            else                                   adv.exposureMode = lock ? 'manual' : 'continuous';
            if (wbModes.includes('manual'))        adv.whiteBalanceMode = lock ? 'manual' : 'continuous';
            else if (wbModes.includes('locked'))   adv.whiteBalanceMode = lock ? 'locked' : 'continuous';
            await applyCamConstraints(adv);
        } catch (_) {}
        // Atualiza estado fora do try para garantir toggle mesmo quando hardware ignora a constraint
        exposureLocked = lock;
        resetDetectionAfterCamChange();
        updateExposureBtn();
    }

    // ---------- zoom (nativo da câmera, com fallback digital) ----------
    function updateZoomBtn() {
        const btn = document.getElementById('btnRoiZoom');
        if (!btn) return;
        btn.textContent = `🔍${cfg.zoom || 1}x`;
        btn.classList.toggle('active', (cfg.zoom || 1) > 1);
    }

    async function applyZoom(level) {
        cfg.zoom = level;
        saveCfg();
        digitalZoomActive = false;
        if (previewVideo) previewVideo.style.transform = '';

        let nativeOk = false;
        const track = stream?.getVideoTracks?.()[0];
        const caps  = track?.getCapabilities?.();
        if (track && caps?.zoom) {
            const zMin = caps.zoom.min || 1;
            const zMax = caps.zoom.max || 1;
            const target = level === 1 ? zMin : Math.min(zMax, Math.max(zMin, level));
            nativeOk = await applyCamConstraints({ zoom: target });
            if (nativeOk) nativeOk = (level === 1) || (target >= level * 0.9);
        }

        if (!nativeOk && level > 1) {
            digitalZoomActive = true;
            if (previewVideo) {
                previewVideo.style.transformOrigin = 'center center';
                previewVideo.style.transform = `scale(${level})`;
            }
        }
        resetDetectionAfterCamChange();
        updateZoomBtn();
        drawRoiOverlay();
    }

    // ---------- calibração de câmera ----------
    async function applyCalib(cap, value) {
        await applyCamConstraints({ [cap]: value });
        resetDetectionAfterCamChange();
    }

    async function restoreCalibration() {
        const track = stream?.getVideoTracks?.()[0];
        if (!track || !cfg.camCalib) return;
        const caps = track.getCapabilities?.() ?? {};
        const adv  = {};
        for (const def of CALIB_DEFS) {
            const val = cfg.camCalib[def.key];
            const c   = caps[def.cap];
            if (val !== undefined && val !== null && c !== undefined) {
                adv[def.cap] = Math.max(Number(c.min ?? val), Math.min(Number(c.max ?? val), val));
            }
        }
        if (Object.keys(adv).length) await applyCamConstraints(adv);
    }

    function buildCalibPanelHTML() {
        const track    = stream?.getVideoTracks?.()[0];
        if (!track) return '';
        const caps     = track.getCapabilities?.() ?? {};
        const settings = track.getSettings?.()     ?? {};

        // --- controles de hardware (dependem do dispositivo) ---
        const hwRows = CALIB_DEFS.filter(d => {
            const c = caps[d.cap];
            return c && typeof c === 'object' && c.min !== undefined;
        }).map(d => {
            const c     = caps[d.cap];
            const min   = Number(c.min);
            const max   = Number(c.max);
            const saved = cfg.camCalib?.[d.key];
            const cur   = settings[d.cap];
            const val   = saved !== undefined && saved !== null ? saved
                        : cur  !== undefined                   ? cur
                        : d.key === 'ev'                       ? 0
                        : (min + max) / 2;
            const v = Math.max(min, Math.min(max, val));
            return `<div class="lt-calib-row">
  <div class="lt-calib-lbl"><span>${d.label}</span><span class="lt-calib-val" id="ltCalibV_${d.key}">${d.fmt(v)}</span></div>
  <input type="range" class="lt-calib-sl" id="ltCalibS_${d.key}" min="${min}" max="${max}" step="${d.step}" value="${v}" data-type="hw" data-cap="${d.cap}" data-key="${d.key}" style="accent-color:${d.color}">
</div>`;
        });
        const hwSection = hwRows.length
            ? `<div class="lt-calib-sep">Câmera (hardware)</div>${hwRows.join('')}`
            : '';

        // --- controles de software (funcionam em qualquer dispositivo) ---
        const sBright   = cfg.camCalib?.softBright   ?? 0;
        const sContrast = cfg.camCalib?.softContrast ?? 1.0;
        const swSection = `<div class="lt-calib-sep">Ajuste de imagem (software)</div>
<div class="lt-calib-row">
  <div class="lt-calib-lbl"><span>Brilho</span><span class="lt-calib-val" id="ltCalibV_softBright">${sBright >= 0 ? '+' : ''}${sBright}</span></div>
  <input type="range" class="lt-calib-sl" id="ltCalibS_softBright" min="-80" max="80" step="5" value="${sBright}" data-type="sw" data-key="softBright" style="accent-color:#e67e22">
</div>
<div class="lt-calib-row">
  <div class="lt-calib-lbl"><span>Contraste</span><span class="lt-calib-val" id="ltCalibV_softContrast">${Number(sContrast).toFixed(2)}×</span></div>
  <input type="range" class="lt-calib-sl" id="ltCalibS_softContrast" min="0.5" max="2.5" step="0.05" value="${sContrast}" data-type="sw" data-key="softContrast" style="accent-color:#2980b9">
</div>`;

        // --- threshold da máscara M (sempre visível) ---
        const thr = cfg.binaryThr ?? 160;
        const maskSection = `<div class="lt-calib-sep">Máscara M — threshold</div>
<div class="lt-calib-row">
  <div class="lt-calib-lbl"><span>Threshold${cfg.binaryMode ? '' : ' <span style="opacity:.55">(M desativado)</span>'}</span><span class="lt-calib-val" id="ltCalibV_binaryThr">${thr}</span></div>
  <input type="range" class="lt-calib-sl" id="ltCalibS_binaryThr" min="0" max="255" step="5" value="${thr}" data-type="mask" data-key="binaryThr" style="accent-color:#b43cdc">
</div>`;

        return hwSection + swSection + maskSection +
            `<div style="text-align:right;margin-top:6px"><button class="lt-calib-rst" id="btnCalibReset" type="button">↺ padrão</button></div>`;
    }

    function wireCalibPanel(panelEl) {
        if (!cfg.camCalib) cfg.camCalib = {};
        panelEl.querySelectorAll('.lt-calib-sl').forEach(slider => {
            const type  = slider.dataset.type;
            const key   = slider.dataset.key;
            const cap   = slider.dataset.cap;
            const valEl = panelEl.querySelector(`#ltCalibV_${key}`);
            slider.addEventListener('input', () => {
                const v = parseFloat(slider.value);
                if (type === 'hw') {
                    const def = CALIB_DEFS.find(d => d.key === key);
                    cfg.camCalib[key] = v;
                    if (valEl && def) valEl.textContent = def.fmt(v);
                    saveCfg();
                    applyCalib(cap, v);
                } else if (type === 'sw') {
                    cfg.camCalib[key] = v;
                    if (valEl) valEl.textContent = key === 'softBright'
                        ? (v >= 0 ? '+' : '') + v
                        : Number(v).toFixed(2) + '×';
                    saveCfg();
                    resetDetectionAfterCamChange(); // brilho/contraste mudou — histórico e fundo obsoletos
                } else if (type === 'mask') {
                    cfg.binaryThr = Math.round(v);
                    if (valEl) valEl.textContent = Math.round(v);
                    saveCfg();
                    // sincroniza slider de overlay se existir
                    const ovSlider = document.getElementById('ltBinaryThrSlider');
                    const ovVal    = document.getElementById('ltBinaryThrVal');
                    if (ovSlider) ovSlider.value = v;
                    if (ovVal)    ovVal.textContent = Math.round(v);
                    resetDetectionAfterCamChange(); // fundo/histórico obsoletos
                }
            });
        });

        panelEl.querySelector('#btnCalibReset')?.addEventListener('click', async () => {
            const track    = stream?.getVideoTracks?.()[0];
            const settings = track?.getSettings?.() ?? {};
            const hwAdv = {};
            panelEl.querySelectorAll('.lt-calib-sl').forEach(slider => {
                const type = slider.dataset.type;
                const key  = slider.dataset.key;
                const cap  = slider.dataset.cap;
                const valEl = panelEl.querySelector(`#ltCalibV_${key}`);
                if (type === 'hw') {
                    const def    = CALIB_DEFS.find(d => d.key === key);
                    const native = settings[cap];
                    const reset  = native !== undefined ? native : (key === 'ev' ? 0 : (Number(slider.min) + Number(slider.max)) / 2);
                    slider.value = reset;
                    if (valEl && def) valEl.textContent = def.fmt(reset);
                    hwAdv[cap] = reset;
                    delete cfg.camCalib[key];
                } else if (type === 'sw') {
                    const reset = key === 'softBright' ? 0 : 1.0;
                    slider.value = reset;
                    if (valEl) valEl.textContent = key === 'softBright' ? '+0' : '1.00×';
                    cfg.camCalib[key] = reset;
                } else if (type === 'mask') {
                    slider.value = 160;
                    if (valEl) valEl.textContent = 160;
                    cfg.binaryThr = 160;
                    const ovSlider = document.getElementById('ltBinaryThrSlider');
                    const ovVal    = document.getElementById('ltBinaryThrVal');
                    if (ovSlider) ovSlider.value = 160;
                    if (ovVal)    ovVal.textContent = 160;
                }
            });
            saveCfg();
            if (track && Object.keys(hwAdv).length) await applyCamConstraints(hwAdv);
            resetDetectionAfterCamChange(); // ajustes de software também mudam a imagem
        });
    }

    // ---------- preview ao vivo ----------
    function injectPreviewStyles() {
        if (document.getElementById('lt-preview-style')) return;
        const s = document.createElement('style');
        s.id = 'lt-preview-style';
        s.textContent = `
          .lt-preview{background:var(--card-bg);border:1px solid var(--border);border-radius:10px;padding:8px;margin-top:8px;box-shadow:var(--shadow-card)}
          .lt-preview-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
          .lt-preview-title{font-size:.75rem;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--text-muted);display:flex;align-items:center;gap:5px}
          .lt-preview-dot{width:6px;height:6px;border-radius:50%;background:#e74c3c;animation:lt-blink 1s infinite}
          @keyframes lt-blink{0%,100%{opacity:1}50%{opacity:.3}}
          .lt-preview-toggle{background:transparent;border:1px solid var(--border);border-radius:5px;color:var(--text-muted);font-size:.75rem;padding:2px 7px;cursor:pointer;line-height:1.4}
          .lt-torch-btn{background:var(--surface);border:1px solid var(--border);border-radius:5px;color:var(--text-muted);font-size:.75rem;padding:2px 7px;cursor:pointer;line-height:1.4;transition:background .15s,color .15s}
          .lt-torch-btn.lt-torch-on{background:#f39c12;border-color:#e67e22;color:#fff}
          .lt-torch-btn.lt-focus-on{background:#2980b9;border-color:#3498db;color:#fff}
          .lt-torch-btn.lt-exp-on{background:#8e44ad;border-color:#9b59b6;color:#fff}
          .lt-torch-btn.lt-bg-on{background:#16a085;border-color:#1abc9c;color:#fff}
          .lt-roi-type-btn.lt-mask-on{background:rgba(180,60,220,0.75);border-color:#b43cdc;color:#fff}
          .lt-binary-ctrl{padding:6px 8px 4px;display:flex;flex-direction:column;gap:3px;background:rgba(0,0,0,.55);border-radius:0 0 6px 6px;margin-top:-2px}
          .lt-binary-ctrl label{font-size:.75rem;color:rgba(255,255,255,.8);font-weight:700;text-align:center;display:flex;justify-content:space-between}
          .lt-binary-ctrl input[type=range]{width:100%;height:4px;cursor:pointer;accent-color:#b43cdc}
          .lt-preview-body{display:flex;gap:8px;align-items:flex-start}
          .lt-preview-body.lt-collapsed{display:none}
          .lt-vfeed{flex:1;background:#000;border-radius:6px;overflow:hidden;aspect-ratio:4/3;min-width:0;position:relative}
          .lt-vfeed video{width:100%;height:100%;object-fit:cover;display:block}
          .lt-vfeed-label{position:absolute;bottom:4px;left:5px;font-size:.75rem;color:rgba(255,255,255,.7);font-weight:700;text-transform:uppercase;pointer-events:none}
          .lt-roi-overlay{position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;touch-action:none;display:block;user-select:none}
          .lt-roi-reset{position:absolute;top:4px;right:4px;background:rgba(0,229,255,.18);border:1px solid #00e5ff;border-radius:4px;color:#00e5ff;font-size:.75rem;font-weight:700;padding:2px 6px;cursor:pointer;line-height:1.4;display:none}
          .lt-vsample{width:72px;flex:none}
          .lt-vsample-canvas{width:72px;height:72px;border-radius:6px;border:1px solid var(--border);display:block;image-rendering:pixelated;image-rendering:crisp-edges;background:#000}
          .lt-vsample-label{font-size:.75rem;color:var(--text-muted);text-align:center;margin-top:3px;font-weight:700;text-transform:uppercase}
          .lt-roi-type-ctrl{position:absolute;top:4px;left:4px;display:flex;gap:3px;z-index:5}
          .lt-roi-type-btn{background:rgba(0,0,0,0.62);border:1px solid rgba(255,255,255,0.22);border-radius:4px;color:rgba(255,255,255,0.82);font-size:.75rem;font-weight:700;padding:3px 6px;cursor:pointer;line-height:1;transition:background .15s,border-color .15s,color .15s;-webkit-tap-highlight-color:transparent}
          .lt-roi-type-btn.active{background:rgba(0,180,220,0.75);border-color:#00b4dc;color:#fff}
          .lt-roi-type-btn.lt-line-active{background:rgba(220,60,60,0.75);border-color:#ff4444;color:#fff}
          .lt-roi-type-btn.lt-bw-on{background:rgba(220,220,220,0.82);border-color:#bbb;color:#111}
          .lt-cam-timer{position:absolute;bottom:24px;right:5px;background:rgba(0,0,0,.55);color:#fff;font-family:monospace;font-size:.75rem;font-weight:bold;padding:3px 7px;border-radius:4px;pointer-events:none;line-height:1.4;text-align:right;white-space:nowrap}
          .lt-torch-btn.lt-calib-on{background:#1a5276;border-color:#2980b9;color:#fff}
          .lt-calib-panel{padding:7px 8px 5px;display:flex;flex-direction:column;gap:5px;border-top:1px solid var(--border);margin:4px -8px 0;background:var(--surface)}
          .lt-calib-panel.lt-calib-hidden{display:none}
          .lt-calib-row{display:flex;flex-direction:column;gap:2px}
          .lt-calib-lbl{font-size:.75rem;color:var(--text-muted);font-weight:700;display:flex;justify-content:space-between;letter-spacing:.02em}
          .lt-calib-sl{width:100%;height:4px;cursor:pointer;display:block;margin:0}
          .lt-calib-none{font-size:.75rem;color:var(--text-muted);text-align:center;padding:4px 0}
          .lt-calib-sep{font-size:.75rem;font-weight:800;text-transform:uppercase;letter-spacing:.06em;color:var(--text-muted);opacity:.7;padding:4px 0 2px;border-top:1px solid var(--border);margin-top:4px}
          .lt-calib-sep:first-child{border-top:none;margin-top:0;padding-top:0}
          .lt-calib-rst{background:transparent;border:1px solid var(--border);border-radius:4px;color:var(--text-muted);font-size:.75rem;padding:2px 8px;cursor:pointer;line-height:1.4}
        `;
        document.head.appendChild(s);
    }

    function applyRoiTypeBtns() {
        const btnRect = document.getElementById('btnRoiRect');
        const btnLine = document.getElementById('btnRoiLine');
        const btnDir  = document.getElementById('btnLineDir');
        const btnBw   = document.getElementById('btnRoiBw');
        const btnSA   = document.getElementById('btnLineSideA');
        const btnSB   = document.getElementById('btnLineSideB');
        if (btnRect) btnRect.classList.toggle('active', roiType === 'rect');
        if (btnLine) btnLine.classList.toggle('lt-line-active', roiType === 'line');
        if (btnDir)  { btnDir.style.display = roiType === 'line' ? '' : 'none'; btnDir.textContent = roiLine.dir === 'vertical' ? '↕' : '↔'; }
        if (btnBw)   btnBw.classList.toggle('lt-bw-on', !!cfg.grayscale && !cfg.binaryMode);
        const btnMask = document.getElementById('btnRoiMask');
        if (btnMask) btnMask.classList.toggle('lt-mask-on', !!cfg.binaryMode);
        const isLine = roiType === 'line';
        const isVert = roiLine.dir === 'vertical';
        if (btnSA) {
            btnSA.style.display = isLine ? '' : 'none';
            btnSA.textContent   = isVert ? '◄' : '▲';
            btnSA.title         = isVert ? 'Entrada pela esquerda' : 'Entrada por cima';
            btnSA.classList.toggle('active', isLine && (isVert ? roiLine.activeSide === 'left' : roiLine.activeSide === 'top'));
        }
        if (btnSB) {
            btnSB.style.display = isLine ? '' : 'none';
            btnSB.textContent   = isVert ? '►' : '▼';
            btnSB.title         = isVert ? 'Entrada pela direita' : 'Entrada por baixo';
            btnSB.classList.toggle('active', isLine && (isVert ? roiLine.activeSide === 'right' : roiLine.activeSide === 'bottom'));
        }
    }

    function showPreview(liveStream) {
        injectPreviewStyles();
        hidePreview();

        torchSupported = checkTorchSupport();
        torchOn           = false;
        focusSupported    = checkFocusSupport();
        focusLocked       = false;
        exposureSupported = checkExposureSupport();
        exposureLocked    = false;

        previewVideo           = document.createElement('video');
        previewVideo.srcObject = liveStream;
        previewVideo.playsInline = true;
        previewVideo.muted     = true;
        previewVideo.autoplay  = true;

        const torchBtn    = torchSupported
            ? `<button class="lt-torch-btn" id="btnLtTorch" type="button" title="Ligar lanterna">🔦 apagada</button>`
            : '';
        const focusBtn    = focusSupported
            ? `<button class="lt-torch-btn" id="btnLtFocus" type="button" title="Travar foco (evita reajuste ao passar objeto)">🔓 foco</button>`
            : '';
        const exposureBtn = `<button class="lt-torch-btn" id="btnLtExposure" type="button" title="Travar exposição (evita auto-exposure)">🔓 exp</button>`;
        const calibBtn    = `<button class="lt-torch-btn" id="btnLtCalib" type="button" title="Painel de calibração da câmera">⚙ calibrar</button>`;
        const bgBtn       = `<button class="lt-torch-btn${bgReference ? ' lt-bg-on' : ''}" id="btnLtBg" type="button" title="Capturar fundo de referência (cena vazia)">${bgReference ? '🎯 fundo ✓' : '🎯 fundo'}</button>`;

        previewWrap = document.createElement('div');
        previewWrap.className = 'lt-preview';
        previewWrap.innerHTML = `
          <div class="lt-preview-head">
            <span class="lt-preview-title">
              <span class="lt-preview-dot"></span>Câmera ao vivo
            </span>
            <span style="display:flex;gap:5px;align-items:center;flex-wrap:wrap">
              ${bgBtn}
              ${calibBtn}
              ${exposureBtn}
              ${focusBtn}
              ${torchBtn}
              <button class="lt-preview-toggle" id="btnLtPreviewToggle" type="button">${previewOpen ? '▲ ocultar' : '▼ mostrar'}</button>
            </span>
          </div>
          <div class="lt-calib-panel lt-calib-hidden" id="ltCalibPanel"></div>
          <div class="lt-preview-body${previewOpen ? '' : ' lt-collapsed'}" id="ltPreviewBody">
            <div class="lt-vfeed" id="ltVfeed">
              <canvas class="lt-roi-overlay" id="ltRoiOverlay"></canvas>
              <div class="lt-roi-type-ctrl" id="ltRoiTypeCtrl">
                <button class="lt-roi-type-btn" id="btnRoiRect" type="button" title="Retângulo de interesse">⬚</button>
                <button class="lt-roi-type-btn" id="btnRoiLine" type="button" title="Linha de gatilho">⊟</button>
                <button class="lt-roi-type-btn" id="btnLineDir" type="button" title="Girar linha 90°" style="display:none">↕</button>
                <button class="lt-roi-type-btn" id="btnLineSideA" type="button" title="Entrada pela esquerda" style="display:none">◄</button>
                <button class="lt-roi-type-btn" id="btnLineSideB" type="button" title="Entrada pela direita" style="display:none">►</button>
                <button class="lt-roi-type-btn${(cfg.zoom||1)>1?' active':''}" id="btnRoiZoom" type="button" title="Zoom (1x → 2x → 3x)">🔍${cfg.zoom||1}x</button>
                <button class="lt-roi-type-btn" id="btnRoiBw"   type="button" title="Escala de cinza / Cor">BW</button>
                <button class="lt-roi-type-btn${cfg.binaryMode?' lt-mask-on':''}" id="btnRoiMask" type="button" title="Máscara binária — silhueta preto/branco (threshold ajustável)">M</button>
              </div>
              ${cfg.binaryMode ? `<div class="lt-binary-ctrl" id="ltBinaryCtrl"><label><span>Threshold</span><span id="ltBinaryThrVal">${cfg.binaryThr||160}</span></label><input type="range" id="ltBinaryThrSlider" min="0" max="255" step="5" value="${cfg.binaryThr||160}"></div>` : ''}
              <button class="lt-roi-reset" id="btnLtRoiReset" type="button" title="Resetar alvo">✕ alvo</button>
              <span class="lt-vfeed-label" id="ltVfeedLabel">vídeo · arraste para definir alvo</span>
              <div class="lt-cam-timer" id="ltCameraTimer"></div>
            </div>
            <div class="lt-vsample">
              <canvas class="lt-vsample-canvas" id="ltSampleCanvas" width="${SAMPLE_W}" height="${SAMPLE_H}"></canvas>
              <div class="lt-vsample-label">sensor ${SAMPLE_W}×${SAMPLE_H}</div>
            </div>
          </div>
        `;

        const anchor = sensorIndicator || btnSensor;
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(previewWrap, anchor.nextSibling);
        }

        const vfeed = document.getElementById('ltVfeed');
        vfeed.insertBefore(previewVideo, document.getElementById('ltRoiOverlay'));

        const overlay = document.getElementById('ltRoiOverlay');
        if (overlay) {
            setupRoiDrag(overlay);
            requestAnimationFrame(() => drawRoiOverlay());
        }

        // aplicar estado inicial dos botões
        applyRoiTypeBtns();

        // rect mode
        document.getElementById('btnRoiRect')?.addEventListener('click', () => {
            roiType = 'rect';
            roi = { x: 0.35, y: 0.35, w: 0.30, h: 0.30 }; // centered 30% por padrão
            applyRoiTypeBtns();
            const lbl = document.getElementById('ltVfeedLabel');
            if (lbl) lbl.textContent = 'vídeo · arraste para definir alvo';
            resetDetectionAfterCamChange();
            drawRoiOverlay();
        });

        // line mode
        document.getElementById('btnRoiLine')?.addEventListener('click', () => {
            roiType = 'line';
            roiLine = { pos: 0.5, dir: 'vertical', activeSide: 'right' };
            applyRoiTypeBtns();
            const lbl = document.getElementById('ltVfeedLabel');
            if (lbl) lbl.textContent = 'linha · arraste · toque p/ trocar lado';
            resetDetectionAfterCamChange();
            drawRoiOverlay();
        });

        // rotate line direction
        document.getElementById('btnLineDir')?.addEventListener('click', () => {
            if (roiLine.dir === 'vertical') {
                roiLine.dir = 'horizontal';
                roiLine.activeSide = 'bottom';
            } else {
                roiLine.dir = 'vertical';
                roiLine.activeSide = 'right';
            }
            applyRoiTypeBtns();
            resetDetectionAfterCamChange();
            drawRoiOverlay();
        });

        // orientation buttons — set active side explicitly
        document.getElementById('btnLineSideA')?.addEventListener('click', () => {
            if (roiType !== 'line') return;
            roiLine.activeSide = roiLine.dir === 'vertical' ? 'left' : 'top';
            applyRoiTypeBtns();
            drawRoiOverlay();
        });
        document.getElementById('btnLineSideB')?.addEventListener('click', () => {
            if (roiType !== 'line') return;
            roiLine.activeSide = roiLine.dir === 'vertical' ? 'right' : 'bottom';
            applyRoiTypeBtns();
            drawRoiOverlay();
        });

        // BW toggle
        document.getElementById('btnRoiBw')?.addEventListener('click', () => {
            cfg.grayscale = !cfg.grayscale;
            saveCfg();
            applyRoiTypeBtns();
            resetDetectionAfterCamChange(); // pixels mudam de cor p/ cinza — evita disparo falso
        });

        // Mask (binary threshold) toggle
        document.getElementById('btnRoiMask')?.addEventListener('click', () => {
            cfg.binaryMode = !cfg.binaryMode;
            saveCfg();
            applyRoiTypeBtns();
            // injetar/remover o slider de threshold ao vivo
            const vfeed = document.getElementById('ltVfeed');
            const existing = document.getElementById('ltBinaryCtrl');
            if (cfg.binaryMode && !existing && vfeed) {
                const ctrl = document.createElement('div');
                ctrl.className = 'lt-binary-ctrl';
                ctrl.id        = 'ltBinaryCtrl';
                ctrl.innerHTML = `<label><span>Threshold mask</span><span id="ltBinaryThrVal">${cfg.binaryThr||160}</span></label><input type="range" id="ltBinaryThrSlider" min="0" max="255" step="5" value="${cfg.binaryThr||160}">`;
                // inserir abaixo da toolbar
                const toolbar = document.getElementById('ltRoiTypeCtrl');
                if (toolbar) vfeed.insertBefore(ctrl, toolbar.nextSibling);
                wireBinarySlider(ctrl);
            } else if (!cfg.binaryMode && existing) {
                existing.remove();
            }
            resetDetectionAfterCamChange(); // imagem processada mudou — fundo/histórico obsoletos
        });

        // Zoom cycle: 1x → 2x → 3x → 1x
        document.getElementById('btnRoiZoom')?.addEventListener('click', () => {
            const next = ((cfg.zoom || 1) % 3) + 1;
            applyZoom(next);
        });

        // reset
        document.getElementById('btnLtRoiReset')?.addEventListener('click', () => {
            if (roiType === 'line') {
                roiLine.pos = 0.5;
            } else {
                roi = { x: 0, y: 0, w: 1, h: 1 };
            }
            resetDetectionAfterCamChange();
            drawRoiOverlay();
        });

        document.getElementById('btnLtPreviewToggle')?.addEventListener('click', () => {
            previewOpen = !previewOpen;
            const body = document.getElementById('ltPreviewBody');
            const btn  = document.getElementById('btnLtPreviewToggle');
            if (body) body.classList.toggle('lt-collapsed', !previewOpen);
            if (btn)  btn.textContent = previewOpen ? '▲ ocultar' : '▼ mostrar';
            if (previewOpen) requestAnimationFrame(() => drawRoiOverlay());
        });

        document.getElementById('btnLtTorch')?.addEventListener('click', () => setTorch(!torchOn));
        document.getElementById('btnLtFocus')?.addEventListener('click', () => setFocusLock(!focusLocked));
        document.getElementById('btnLtExposure')?.addEventListener('click', () => setExposureLock(!exposureLocked));

        // Capturar/limpar fundo de referência (subtração de fundo no motion)
        document.getElementById('btnLtBg')?.addEventListener('click', () => {
            if (bgReference) {
                bgReference = null; bgArmed = true; captureBgNext = false;
                updateBgBtn();
            } else {
                captureBgNext = true;           // captura no próximo frame (após warm-up)
                const btn = document.getElementById('btnLtBg');
                if (btn) btn.textContent = '🎯 capturando…';
            }
        });

        // painel de calibração
        document.getElementById('btnLtCalib')?.addEventListener('click', () => {
            calibPanelOpen = !calibPanelOpen;
            const panel = document.getElementById('ltCalibPanel');
            const btn   = document.getElementById('btnLtCalib');
            if (!panel) return;
            if (calibPanelOpen && !panel.children.length) {
                panel.innerHTML = buildCalibPanelHTML();
                wireCalibPanel(panel);
            }
            panel.classList.toggle('lt-calib-hidden', !calibPanelOpen);
            if (btn) btn.classList.toggle('lt-calib-on', calibPanelOpen);
        });

        // wira slider caso binaryMode já estava ativo ao abrir
        if (cfg.binaryMode) {
            const ctrl = document.getElementById('ltBinaryCtrl');
            if (ctrl) wireBinarySlider(ctrl);
        }
    }

    function wireBinarySlider(ctrl) {
        const slider = ctrl.querySelector('#ltBinaryThrSlider');
        const valEl  = ctrl.querySelector('#ltBinaryThrVal');
        if (!slider) return;
        slider.addEventListener('input', () => {
            const v = parseInt(slider.value, 10);
            cfg.binaryThr = v;
            if (valEl) valEl.textContent = v;
            saveCfg();
            resetDetectionAfterCamChange(); // threshold mudou — fundo/histórico obsoletos
        });
    }

    function hidePreview() {
        if (torchOn) setTorch(false);
        if (exposureLocked) setExposureLock(false).catch(()=>{});
        exposureLocked = false;
        if (previewVideo) { previewVideo.srcObject = null; previewVideo = null; }
        if (previewWrap)  { previewWrap.remove(); previewWrap = null; }
    }

    function updatePreviewCanvas() {
        if (!previewOpen) return;
        const dest = document.getElementById('ltSampleCanvas');
        if (dest && cvs) { const dCtx = dest.getContext('2d'); if (dCtx) dCtx.drawImage(cvs, 0, 0); }
        const camTimer = document.getElementById('ltCameraTimer');
        if (camTimer) {
            const live = document.getElementById('liveTimer');
            const total = document.getElementById('totalTimer');
            camTimer.textContent = (live ? live.textContent : '00:00.00') + ' · ' + (total ? total.textContent : '00:00');
        }
    }

    // ---------- iniciar câmera ----------
    async function startSensor() {
        if (isActive || isStarting) return;
        if (!navigator.mediaDevices?.getUserMedia) {
            vacAviso('Câmera não suportada neste dispositivo.\nUtilize HTTPS e um navegador moderno.');
            return;
        }
        isStarting = true;
        try {
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: Object.assign({ facingMode: { ideal: 'environment' } }, VIDEO_BASE)
                });
            } catch (err) {
                // Aparelho não aceita o formato pedido (ex.: frameRate.max) — tenta o mínimo.
                if (err?.name !== 'OverconstrainedError') throw err;
                stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
            }
            camAdvanced = {};   // novo stream: começa sem constraints acumuladas

            // Câmera perdida (outro app assumiu, permissão revogada, cabo/USB): sem isto
            // o sensor seguia "ligado" analisando um frame congelado.
            const track0 = stream.getVideoTracks()[0];
            if (track0) track0.addEventListener('ended', () => { if (isActive) stopSensor(); });

            video              = document.createElement('video');
            video.srcObject    = stream;
            video.playsInline  = true;
            video.setAttribute('playsinline', '');   // iOS antigo exige o atributo, não só a propriedade
            video.muted        = true;
            video.setAttribute('muted', '');
            await video.play();

            cvs        = document.createElement('canvas');
            cvs.width  = SAMPLE_W;
            cvs.height = SAMPLE_H;
            ctx        = cvs.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('canvas 2D indisponível');

            if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
            onCooldown  = false;
            isActive    = true;
            isArmed     = false;
            discardNext = false;
            prevLum     = -1;
            prevPixels  = null;
            prevZone    = null;
            flashCount  = 0;
            motionStreak = 0;
            prevLumGlobal = -1;
            lastAnalysisTs = 0;
            bgReference   = null;
            bgArmed       = true;
            captureBgNext = (cfg.mode === 'motion' && cfg.motionBg); // auto-captura fundo após warm-up
            warmupUntil  = Date.now() + START_WARMUP_MS;
            lumHistory    = [];
            changeBaseline = null;
            updateCountDisplay();
            rafId = requestAnimationFrame(analyseFrame);
            updateUI(true);
            showPreview(stream);
            if ((cfg.zoom || 1) > 1) applyZoom(cfg.zoom);
            restoreCalibration();

        } catch (err) {
            // Falhou depois de abrir o stream (ex.: video.play): libera a câmera,
            // senão o LED/câmera ficava preso até recarregar a página.
            if (!isActive) {
                if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
                video = cvs = ctx = null;
            }
            const name = err?.name;
            const msg = (name === 'NotAllowedError' || name === 'SecurityError')
                ? 'Permissão negada.\nLibere o acesso à câmera nas configurações do navegador.'
                : name === 'NotReadableError'
                ? 'A câmera está em uso por outro aplicativo.\nFeche-o e tente novamente.'
                : (name === 'NotFoundError' || name === 'OverconstrainedError')
                ? 'Nenhuma câmera compatível foi encontrada neste dispositivo.'
                : 'Não foi possível acessar a câmera:\n' + (err?.message || String(err));
            vacAviso(msg);
        } finally {
            isStarting = false;
        }
    }

    // ---------- parar câmera ----------
    function stopSensor() {
        isActive    = false;
        isArmed     = false;
        discardNext = false;
        flashCount  = 0;
        lastLapTs   = 0;
        prevPixels  = null;
        prevZone    = null;
        bgReference = null; captureBgNext = false; bgArmed = true;
        digitalZoomActive = false;
        camAdvanced = {};
        if (rafId)  { cancelAnimationFrame(rafId); rafId = null; }
        if (cooldownTimer) { clearTimeout(cooldownTimer); cooldownTimer = null; }
        onCooldown = false;
        calibPanelOpen = false;
        hidePreview();
        if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
        torchOn = false; torchSupported = false;
        if (focusLocked) setFocusLock(false);
        focusLocked = false; focusSupported = false;
        roi = { x: 0, y: 0, w: 1, h: 1 }; roiMode = 'idle'; roiStart = null; roiAnchor = null; roiSnap = null;
        roiType = 'rect'; roiLine = { pos: 0.5, dir: 'vertical', activeSide: 'right' };
        lineMode = 'idle'; lineDragStart = null;
        video = cvs = ctx = null;
        prevLum = -1;
        lumHistory = [];
        changeBaseline = null;
        updateUI(false);
        updateArmedUI();
        if (sensorBarFill) { sensorBarFill.style.width = '0%'; sensorBarFill.dataset.zone = ''; }
        updateCountDisplay();
    }

    // ---------- atualiza UI ----------
    function updateUI(active) {
        if (btnSensor) {
            btnSensor.classList.toggle('sensor-active', active);
            btnSensor.setAttribute('aria-pressed', String(active));
            btnSensor.title = active
                ? 'Sensor ativo — toque para desativar'
                : 'Ativar sensor de câmera';
        }
        if (sensorIndicator) {
            sensorIndicator.style.display = active ? 'flex' : 'none';
        }
        if (typeof window.renderAppControls === 'function') window.renderAppControls();
    }

    // ---------- controles de configuração ----------
    function applyFplButtons() {
        if (!btnFplMinus || !btnFplPlus) return;
        btnFplMinus.disabled = cfg.flashesPerLap <= 1;
        btnFplPlus.disabled  = cfg.flashesPerLap >= 10;
    }

    function applySensButtons() {
        const lvl = cfg.sensLevel ?? 5;
        if (sensorSensLabel) sensorSensLabel.textContent = 'Sensibilidade - ' + lvl + ' (' + (cfg.mode || 'flash') + ')';
        if (btnSensMinus) btnSensMinus.disabled = lvl <= 1;
        if (btnSensPlus)  btnSensPlus.disabled  = lvl >= 10;
    }

    function applyOutlierUI() {
        const ms = cfg.minCycleMs ?? 0;
        if (sensorOutlierInput) {
            sensorOutlierInput.value = ms > 0 ? (ms / 1000).toFixed(1) : '';
        }
        if (typeof window.renderAppControls === 'function') window.renderAppControls();
    }

    function applyModeButtons() {
        modeBtns.forEach(btn => btn.classList.toggle('active', btn.dataset.mode === cfg.mode));
        if (sensorFplLabel) {
            sensorFplLabel.textContent =
                cfg.mode === 'color'  ? 'troca/lap'  :
                cfg.mode === 'motion' ? 'evento/lap' : 'flash/lap';
        }
        if (isActive) {
            prevPixels = null;
            prevZone   = null;
            prevLum    = -1;
            flashCount = 0;
            motionStreak = 0;
            prevLumGlobal = -1;
            // ao trocar de modo: recaptura fundo se for motion, senão descarta
            bgReference   = null;
            bgArmed       = true;
            captureBgNext = (cfg.mode === 'motion' && cfg.motionBg);
            updateBgBtn();
            warmupUntil  = Date.now() + WARMUP_MS;
            updateCountDisplay();
            if (sensorBarFill) { sensorBarFill.style.width = '0%'; sensorBarFill.dataset.zone = ''; }
        }
    }

    // ---------- inicialização ----------
    function init() {
        btnSensor       = document.getElementById('btnSensor');
        sensorIndicator = document.getElementById('sensorIndicator');
        sensorBarFill   = document.getElementById('sensorBarFill');
        sensorCountEl   = document.getElementById('sensorFlashCount');
        sensorFplEl     = document.getElementById('sensorFpl');
        sensorFplLabel  = document.getElementById('sensorFplLabel');
        btnFplMinus     = document.getElementById('btnFplMinus');
        btnFplPlus      = document.getElementById('btnFplPlus');
        btnSensMinus       = document.getElementById('btnSensMinus');
        btnSensPlus        = document.getElementById('btnSensPlus');
        sensorSensLabel    = document.getElementById('sensorSensLabel');
        sensorOutlierInput = document.getElementById('sensorOutlierInput');
        modeBtns           = Array.from(document.querySelectorAll('.sensor-mode-btn'));
        btnLap          = document.getElementById('btnLap');
        btnStart        = document.getElementById('btnStart');
        btnAutoStart    = document.getElementById('btnAutoStart');
        btnDiscardFirst = document.getElementById('btnDiscardFirst');
        armedLabel      = document.getElementById('sensorArmedLabel');

        if (!btnSensor) return;

        btnSensor.addEventListener('click', () => {
            if (isActive) stopSensor(); else startSensor();
        });

        btnFplMinus?.addEventListener('click', () => {
            cfg.flashesPerLap = Math.max(1, cfg.flashesPerLap - 1);
            flashCount = Math.min(flashCount, cfg.flashesPerLap - 1);
            saveCfg(); updateCountDisplay(); applyFplButtons();
        });
        btnFplPlus?.addEventListener('click', () => {
            cfg.flashesPerLap = Math.min(10, cfg.flashesPerLap + 1);
            saveCfg(); updateCountDisplay(); applyFplButtons();
        });

        btnSensMinus?.addEventListener('click', () => {
            cfg.sensLevel = Math.max(1, (cfg.sensLevel ?? 5) - 1);
            cfg.sensByMode[cfg.mode] = cfg.sensLevel;
            saveCfg(); applySensButtons();
        });
        btnSensPlus?.addEventListener('click', () => {
            cfg.sensLevel = Math.min(10, (cfg.sensLevel ?? 5) + 1);
            cfg.sensByMode[cfg.mode] = cfg.sensLevel;
            saveCfg(); applySensButtons();
        });

        modeBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                cfg.mode = btn.dataset.mode;
                const saved = cfg.sensByMode && cfg.sensByMode[cfg.mode];
                if (Number.isInteger(saved) && saved >= 1 && saved <= 10) cfg.sensLevel = saved;
                saveCfg(); applyModeButtons(); applySensButtons();
                if (cfg.mode === 'motion' && roiType !== 'line') {
                    roiType = 'line';
                    roiLine = { pos: 0.5, dir: 'vertical', activeSide: 'right' };
                    applyRoiTypeBtns();
                    if (isActive) drawRoiOverlay();
                }
            });
        });

        btnAutoStart?.addEventListener('click', () => {
            cfg.autoStart = !cfg.autoStart;
            if (!cfg.autoStart && isArmed) { isArmed = false; updateArmedUI(); }
            saveCfg();
            applyOptionButtons();
        });
        btnDiscardFirst?.addEventListener('click', () => {
            cfg.discardFirst = !cfg.discardFirst;
            saveCfg();
            applyOptionButtons();
        });

        document.addEventListener('click', e => {
            const action = e.target?.closest('[data-action]')?.dataset?.action;

            if (action === 'start' && !fromSensor && isActive) {
                if (cfg.autoStart && !isArmed) {
                    e.stopPropagation();
                    isArmed = true;
                    updateArmedUI();
                } else {
                    // 2º toque com o sensor armado = início manual. Sem desarmar, o 1º evento
                    // do sensor era consumido como "início" (já em andamento) e a volta se perdia.
                    if (isArmed) { isArmed = false; updateArmedUI(); }
                    if (cfg.discardFirst) discardNext = true;
                }
            }
        }, true);

        function commitOutlierInput() {
            const raw = parseFloat(sensorOutlierInput?.value ?? '');
            const val = Number.isFinite(raw) && raw > 0
                ? Math.min(300, Math.max(0, Math.round(raw * 10) / 10))
                : 0;
            cfg.minCycleMs = Math.round(val * 1000);
            saveCfg(); applyOutlierUI();
        }
        sensorOutlierInput?.addEventListener('change', commitOutlierInput);
        sensorOutlierInput?.addEventListener('blur',   commitOutlierInput);

        // Zerar medição desliga o sensor — só quando o zerar é confirmado (antes,
        // cancelar o modal de confirmação também desligava a câmera).
        document.addEventListener('crono:reset', () => { if (isActive) stopSensor(); });

        // Ao voltar do segundo plano a câmera esteve parada: o frame anterior está
        // velho e a diferença contra ele dispararia uma volta fantasma.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible' || !isActive) return;
            // iOS/Android pausam o <video> em segundo plano e não retomam sozinhos:
            // o sensor ficava "ligado" analisando um frame congelado.
            if (video && video.paused) video.play().catch(() => {});
            if (previewVideo && previewVideo.paused) previewVideo.play().catch(() => {});
            resetDetectionAfterCamChange();
        });

        applyFplButtons();
        applySensButtons();
        applyOutlierUI();
        applyModeButtons();
        applyOptionButtons();
        updateCountDisplay();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.resetSensorCount = function () { flashCount = 0; lastLapTs = 0; updateCountDisplay(); };
    window.getSensorMinMs   = function () { return cfg.minCycleMs ?? 0; };
})();
