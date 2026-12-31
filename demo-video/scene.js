/* Deterministic 80-second 1080p Cinema Renderer for DragonPet Studio */
(function () {
  const DURATION = 80;
  const sprites = {};
  let spriteManifest = {};

  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const easeOutCubic = (x) => 1 - Math.pow(1 - clamp01(x), 3);
  const easeInOutCubic = (x) => {
    const t = clamp01(x);
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  };
  const lerp = (a, b, t) => a + (b - a) * clamp01(t);

  /* ===================== PRE-BAKED ORBITAL RING ENGINE ===================== */
  const ORBIT_RINGS = [
    { r: 0.14, text: 'OPENCODE · 2.6.6 · ', speed: 0.24, fs: 10.5, a: 0.55, dir: 1 },
    { r: 0.22, text: 'DRAGONPET AGENT · LOCAL SKILLS · ', speed: 0.19, fs: 12, a: 0.68, dir: -1 },
    { r: 0.30, text: 'THE DESKTOP ARCHITECTURE · WORKSPACE APPROVAL · ', speed: 0.15, fs: 13.5, a: 0.78, dir: 1 },
    { r: 0.38, text: 'SENSEVOICE OFFLINE ASR · VISION DIAGNOSIS · ', speed: 0.125, fs: 15, a: 0.85, dir: -1 },
    { r: 0.47, text: 'DRAGONPET STUDIO · THE DESKTOP AGENT ARCHITECTURE · ', speed: 0.105, fs: 16.5, a: 0.9, dir: 1 },
    { r: 0.57, text: 'UNIFIED 28 TOOLS · ISOLATED BROWSER · MARKDOWN REPORTS · ', speed: 0.088, fs: 18, a: 0.92, dir: -1 },
    { r: 0.68, text: 'THE DESKTOP AGENT ARCHITECTURE · OPENCODE ENGINE · ', speed: 0.074, fs: 20, a: 0.95, dir: 1 },
    { r: 0.80, text: 'SKILLS · MEMORY · TELEMETRY · SHORTCUTS · OPENCODE · ', speed: 0.062, fs: 22, a: 0.95, dir: -1 },
    { r: 0.93, text: 'THE DESKTOP AGENT ARCHITECTURE · DRAGONPET STUDIO · ', speed: 0.052, fs: 24, a: 0.9, dir: 1 }
  ];

  let bakedRings = [];
  let bakedDots = null;

  function bakeOrbitalAssets() {
    const maxR = 640;
    // Polar dot grid
    const dSize = maxR * 2 + 20;
    const dCan = document.createElement('canvas');
    dCan.width = dSize;
    dCan.height = dSize;
    const dctx = dCan.getContext('2d');
    dctx.fillStyle = 'rgba(238,237,231,0.22)';
    for (let ri = 1; ri <= 10; ri++) {
      const r = (maxR * ri) / 10;
      for (let s = 0; s < 36; s++) {
        const a = (s / 36) * Math.PI * 2;
        dctx.fillRect(dSize / 2 + Math.cos(a) * r - 1, dSize / 2 + Math.sin(a) * r - 1, 2, 2);
      }
    }
    bakedDots = dCan;

    bakedRings = ORBIT_RINGS.map((ring, idx) => {
      const rad = maxR * ring.r;
      const pad = Math.ceil(ring.fs * 1.5);
      const sz = Math.ceil((rad + pad) * 2);
      const c = document.createElement('canvas');
      c.width = sz;
      c.height = sz;
      const ctx = c.getContext('2d');
      ctx.font = `500 ${ring.fs}px "JetBrains Mono", Consolas, monospace`;
      ctx.fillStyle = '#eeede7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const slots = Math.max(14, Math.floor((2 * Math.PI * rad) / (ring.fs * 0.84)));
      const step = (Math.PI * 2) / slots;
      for (let i = 0; i < slots; i++) {
        const ch = ring.text[i % ring.text.length];
        if (ch === ' ') continue;
        const th = i * step;
        ctx.save();
        ctx.translate(sz / 2 + Math.cos(th) * rad, sz / 2 + Math.sin(th) * rad);
        ctx.rotate(th + Math.PI / 2);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
      }
      return { canvas: c, size: sz, ...ring, phase: idx * 0.65 };
    });
  }

  function drawOrbital(canvasId, localT, bloomDur = 1.4) {
    const can = document.getElementById(canvasId);
    if (!can) return;
    const ctx = can.getContext('2d');
    const w = can.width;
    const h = can.height;
    ctx.fillStyle = '#161615';
    ctx.fillRect(0, 0, w, h);

    const cx = w * 0.52;
    const cy = h * 0.5;
    const bloom = clamp01(localT / bloomDur);

    if (bakedDots) {
      ctx.globalAlpha = bloom;
      ctx.drawImage(bakedDots, cx - bakedDots.width / 2, cy - bakedDots.height / 2);
    }

    for (let i = 0; i < bakedRings.length; i++) {
      const r = bakedRings[i];
      const delay = i * 0.055;
      const lp = clamp01((bloom - delay) / (1 - delay));
      if (lp <= 0.01) continue;
      const eased = easeOutCubic(lp);
      const scale = 0.5 + 0.5 * eased;
      const drawSz = r.size * scale;
      ctx.save();
      ctx.globalAlpha = r.a * eased;
      ctx.translate(cx, cy);
      ctx.rotate(localT * r.speed * r.dir + r.phase);
      ctx.drawImage(r.canvas, -drawSz / 2, -drawSz / 2, drawSz, drawSz);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /* ===================== VIDEO 5 ASCII PIXEL-BLOCK DISSOLVE ===================== */
  let asciiPattern = null;
  const CELL = 24;
  const COLS = Math.ceil(1920 / CELL);
  const ROWS = Math.ceil(1080 / CELL);
  const coverMap = new Float32Array(COLS * ROWS);
  const clearMap = new Float32Array(COLS * ROWS);

  function initAsciiOverlay() {
    const tile = document.createElement('canvas');
    tile.width = 240;
    tile.height = 240;
    const tctx = tile.getContext('2d');
    tctx.fillStyle = '#161615';
    tctx.fillRect(0, 0, 240, 240);
    tctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
    tctx.textBaseline = 'top';
    const chars = '@#%8&01/+*=:.-';
    let s = 1337;
    const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    for (let y = 0; y < 240; y += 11) {
      for (let x = 0; x < 240; x += 9) {
        const r = rnd();
        tctx.fillStyle = `rgba(238,237,231,${r > 0.78 ? 0.65 : r > 0.42 ? 0.35 : 0.16})`;
        tctx.fillText(chars[Math.floor(r * chars.length)], x, y);
      }
    }
    const overlay = document.getElementById('ascii-overlay');
    asciiPattern = overlay.getContext('2d').createPattern(tile, 'repeat');

    const cx = COLS * 0.5;
    const cy = ROWS * 0.5;
    const maxD = Math.hypot(cx, cy);
    s = 9001;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const d = Math.hypot(c + 0.5 - cx, r + 0.5 - cy) / maxD;
        const n = rnd();
        coverMap[r * COLS + c] = (1 - d) * 0.35 + n * 0.65;
        clearMap[r * COLS + c] = d * 0.72 + n * 0.28;
      }
    }
  }

  const TRANSITIONS = [8.0, 30.0, 42.0, 54.0, 66.0, 74.0];

  function drawAsciiTransitions(t) {
    const can = document.getElementById('ascii-overlay');
    const ctx = can.getContext('2d');
    ctx.clearRect(0, 0, 1920, 1080);

    for (const mid of TRANSITIONS) {
      const start = mid - 0.18;
      const end = mid + 0.34;
      if (t < start || t > end) continue;

      ctx.fillStyle = asciiPattern || '#161615';
      if (t < mid - 0.02) {
        const p = (t - start) / 0.16;
        const wave = p * 1.15;
        ctx.beginPath();
        for (let r = 0; r < ROWS; r++) {
          const y = r * CELL;
          const off = r * COLS;
          for (let c = 0; c < COLS; c++) {
            if (coverMap[off + c] <= wave) ctx.rect(c * CELL, y, CELL, CELL);
          }
        }
        ctx.fill();
      } else if (t < mid + 0.03) {
        ctx.fillRect(0, 0, 1920, 1080);
      } else {
        const p = clamp01((t - (mid + 0.03)) / 0.31);
        const wave = (1 - Math.pow(1 - p, 2.3)) * 1.12;
        ctx.beginPath();
        for (let r = 0; r < ROWS; r++) {
          const y = r * CELL;
          const off = r * COLS;
          for (let c = 0; c < COLS; c++) {
            if (clearMap[off + c] > wave) ctx.rect(c * CELL, y, CELL, CELL);
          }
        }
        ctx.fill();
      }
      return;
    }

    // Gentle fade-out on final 1.2s of Act 8
    if (t > 78.6) {
      const a = easeInOutCubic((t - 78.6) / 1.4);
      ctx.fillStyle = `rgba(22, 22, 21, ${a})`;
      ctx.fillRect(0, 0, 1920, 1080);
    }
  }

  /* ===================== PET SPRITE RENDERER ===================== */
  function drawPetSprite(canvasId, key, t) {
    const can = document.getElementById(canvasId);
    const meta = spriteManifest[key];
    const img = sprites[key];
    if (!can || !meta || !img) return;
    const ctx = can.getContext('2d');
    ctx.clearRect(0, 0, can.width, can.height);
    const frameIdx = Math.floor(t * meta.fps) % meta.frames;
    ctx.drawImage(img, frameIdx * meta.w, 0, meta.w, meta.h, 0, 0, can.width, can.height);
  }

  /* ===================== STUDIO SUB-SCENE TEMPLATES (ACTS 4-6) ===================== */
  let lastStudioScene = '';

  function setStudioBody(sceneKey, html) {
    if (lastStudioScene === sceneKey) return;
    lastStudioScene = sceneKey;
    document.getElementById('st-body').innerHTML = html;
  }

  function updateSidebarSlider(activeIndexFloat, activeDiscrete) {
    const slider = document.getElementById('st-nav-slider');
    if (slider) {
      slider.style.transform = `translate3d(0, ${activeIndexFloat * 46}px, 0)`;
    }
    document.querySelectorAll('#st-nav-wrap .st-nav-btn').forEach((el, i) => {
      el.classList.toggle('active', i === activeDiscrete);
    });
  }

  function setCursor(visible, x, y, clicking = false) {
    const cur = document.getElementById('demo-cursor');
    if (!visible) {
      cur.style.display = 'none';
      return;
    }
    cur.style.display = 'block';
    cur.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${clicking ? 0.84 : 1})`;
  }

  function renderStudioActs(t) {
    // Smooth deterministic marquee offset
    const marquee = document.getElementById('st-marquee-track');
    const mOff = -((t * 68) % 610);
    marquee.style.transform = `translate3d(${mOff}px, 0, 0)`;

    // Live telemetry numbers
    document.getElementById('insp-cpu').textContent = `${(14.8 + Math.sin(t * 0.9) * 2.1).toFixed(1)}%`;
    document.getElementById('insp-mem').textContent = `${(57.4 + Math.cos(t * 0.5) * 0.6).toFixed(1)}%`;

    const tracesEl = document.getElementById('insp-traces');
    const reportSlot = document.getElementById('insp-report-slot');

    /* ---------- ACT 4 (30-42s): Studio 3-Col + Skills + Model Switch + Slash Menu ---------- */
    if (t < 42) {
      document.getElementById('insp-policy').textContent = '工作区审批';
      document.getElementById('st-cmd-mode').textContent = 'APPROVAL';
      reportSlot.innerHTML = '<span style="color:var(--ink-3);">当前会话暂无报告</span>';
      tracesEl.innerHTML = `
        <div class="mini-term-row"><span><span class="dot-sq ok"></span> open_whitelisted_app</span><span style="color:var(--on-dark-muted);">34ms</span></div>
        <div class="mini-term-row"><span><span class="dot-sq ok"></span> create_reminder</span><span style="color:var(--on-dark-muted);">12ms</span></div>
        <div class="mini-term-row"><span><span class="dot-sq ok"></span> read_skill</span><span style="color:var(--on-dark-muted);">8ms</span></div>
      `;

      // Glide sidebar pill: 30-32.8 at 0 (Chat) -> 32.8-36.2 at 1 (Skills) -> 36.2-42 at 0 (Chat)
      let navPos = 0;
      let navActive = 0;
      if (t >= 32.8 && t < 36.2) {
        navPos = easeInOutCubic((t - 32.8) / 0.36);
        navActive = t >= 32.95 ? 1 : 0;
      } else if (t >= 36.2) {
        navPos = 1 - easeInOutCubic((t - 36.2) / 0.36);
        navActive = t >= 36.35 ? 0 : 1;
      }
      updateSidebarSlider(navPos, navActive);

      if (t >= 32.95 && t < 36.35) {
        // SKILLS TAB VIEW
        document.getElementById('st-crumb-title').textContent = '技能库';
        setCursor(t < 33.4, lerp(420, 185, (t - 32.1) / 0.65), lerp(360, 266, (t - 32.1) / 0.65), t >= 32.75 && t <= 32.92);
        setStudioBody(
          'act4-skills',
          `<div style="padding:28px 34px;display:flex;flex-direction:column;gap:20px;height:100%;">
            <div style="display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:16px;border-bottom:1px dashed var(--line-dashed);">
              <div>
                <div class="mono" style="font-size:12px;color:var(--ink-3);letter-spacing:0.08em;">02 / EXTERNAL SKILLS ECOSYSTEM</div>
                <h2 style="font-size:30px;font-weight:600;letter-spacing:-0.03em;margin-top:4px;">任意路径 Skills 技能库</h2>
              </div>
              <div class="split-btn" style="font-size:12px;"><span class="sb" style="padding:8px 14px;">+ 添加目录</span><span class="sb dot" style="padding:8px 14px;">24 已加载</span></div>
            </div>
            <div style="padding:14px 18px;border-radius:8px;background:var(--paper-elev);border:1px solid var(--line);display:flex;justify-content:space-between;align-items:center;font-family:var(--mono);font-size:13px;">
              <span>SCAN DIR · <strong>D:\\agent\\skills</strong></span>
              <span style="padding:3px 9px;border-radius:4px;background:var(--ink);color:var(--on-dark);font-size:11px;">AUTO-WATCHING</span>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
              ${[
                ['/grill-me', '深度方案质询与架构推演，逐条收敛设计分支'],
                ['/de-ai-ui', '四步去 AI 味界面重构，中性色阶与工业级排版'],
                ['/extract-taste', '从网页或视频提取色彩、字体、动效与视觉规范'],
                ['/frontend-design', '高辨识度前端界面与交互设计指南'],
                ['/ui-ux-pro-max', '多端 UI/UX 配色、字体配对与组件最佳实践'],
                ['/vercel-react-best-practices', 'React/Next.js 渲染与打包性能优化规范']
              ]
                .map(
                  ([name, desc]) => `
                <div style="padding:16px 18px;border-radius:8px;background:var(--paper-elev);border:1px solid var(--line);display:flex;flex-direction:column;gap:8px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <strong class="mono" style="font-size:15px;">${name}</strong>
                    <span class="mono" style="font-size:11px;padding:3px 9px;border-radius:4px;background:var(--ink);color:var(--on-dark);">调用 ▪</span>
                  </div>
                  <div style="font-size:13.5px;color:var(--ink-2);line-height:1.5;">${desc}</div>
                </div>`
                )
                .join('')}
            </div>
          </div>`
        );
      } else {
        // CHAT HOME + MODEL SWITCHER (36.4-39s) + SLASH MENU (39-42s)
        document.getElementById('st-crumb-title').textContent = '对话';
        const showModelPop = t >= 36.6 && t < 39.0;
        const showSlashPop = t >= 39.0;
        const switchedToLocal = t >= 37.9 && t < 39.2;
        document.getElementById('insp-model').textContent = switchedToLocal ? 'Qwen3-8B' : 'DeepSeek';
        document.getElementById('st-foot-model').textContent = switchedToLocal
          ? 'FemmeSoule · Qwen3-8B (Local)'
          : 'FemmeSoule · DeepSeek-Flash';

        setStudioBody(
          'act4-chat',
          `<div style="flex:1;display:flex;flex-direction:column;justify-content:space-between;padding:28px 34px 24px;">
            <div style="display:grid;grid-template-columns:1.1fr 0.9fr;gap:24px;align-items:stretch;">
              <div style="display:flex;flex-direction:column;justify-content:center;gap:14px;">
                <span class="mono" style="font-size:11.5px;color:var(--ink-3);letter-spacing:0.1em;">03 / MULTI-MODEL &amp; SLASH SKILLS</span>
                <h2 style="font-size:34px;font-weight:600;letter-spacing:-0.035em;line-height:1.14;">云端 / 本地模型秒切，<br />输入 / 即唤任意技能。</h2>
                <p style="font-size:14.5px;color:var(--ink-2);line-height:1.6;">统一兼容 DeepSeek 等云端 API 与本机 Ollama / GGUF 模型；斜杠指令与主流 Agent 完全一致。</p>
              </div>
              <div style="position:relative;border-radius:12px;background:var(--ink);color:var(--on-dark);padding:22px 24px;display:flex;flex-direction:column;justify-content:space-between;min-height:220px;">
                <div class="mono" style="font-size:11px;color:var(--on-dark-muted);letter-spacing:0.08em;">ACTIVE RUNTIME · OPENCODE</div>
                <div class="tnum" style="font-size:56px;font-weight:600;letter-spacing:-0.05em;line-height:1;">52</div>
                <div class="mono" style="font-size:12px;color:var(--on-dark-2);">28 CORE TOOLS + 24 EXTERNAL SKILLS</div>
              </div>
            </div>

            <div style="position:relative;">
              <div id="act4-popup-slot" style="margin-bottom:12px;"></div>
              <div style="border-radius:12px;background:var(--paper-elev);border:1.5px solid var(--ink);padding:16px 18px;display:flex;flex-direction:column;gap:12px;">
                <div id="act4-composer-text" style="font-size:16px;color:var(--ink);min-height:28px;">输入问题，或键入 / 调用技能与指令...</div>
                <div style="display:flex;justify-content:space-between;align-items:center;padding-top:10px;border-top:1px dashed var(--line-dashed);">
                  <div style="display:flex;gap:8px;font-family:var(--mono);font-size:12px;">
                    <span style="padding:6px 10px;border-radius:5px;background:var(--paper);border:1px solid var(--line);">+</span>
                    <span id="act4-pill-skill" style="padding:6px 12px;border-radius:5px;background:var(--paper);border:1px solid var(--line);">/ 技能与指令</span>
                    <span id="act4-pill-model" style="padding:6px 12px;border-radius:5px;background:var(--paper);border:1px solid var(--line);">DeepSeek-V4.1-Flash ▾</span>
                  </div>
                  <div class="split-btn" style="font-size:12px;"><span class="sb dot" style="padding:7px 14px;">发送 ↑</span></div>
                </div>
              </div>
            </div>
          </div>`
        );

        const popSlot = document.getElementById('act4-popup-slot');
        const compText = document.getElementById('act4-composer-text');
        const pillModel = document.getElementById('act4-pill-model');
        const pillSkill = document.getElementById('act4-pill-skill');

        if (showModelPop) {
          pillModel.style.background = '#161615';
          pillModel.style.color = '#eeede7';
          pillModel.textContent = switchedToLocal ? 'Qwen3-8B (Local GGUF) ▾' : 'DeepSeek-V4.1-Flash ▾';
          pillSkill.style.background = 'var(--paper)';
          pillSkill.style.color = 'var(--ink)';
          compText.textContent = '输入问题，或键入 / 调用技能与指令...';
          popSlot.innerHTML = `
            <div style="background:var(--paper-elev);border:1.5px solid var(--line-strong);border-radius:10px;padding:12px;box-shadow:0 16px 36px rgba(0,0,0,0.14);width:480px;">
              <div class="mono" style="font-size:11px;color:var(--ink-3);padding:4px 8px 8px;">SWITCH MODEL · 云端预设 / 本地推理</div>
              <div style="padding:10px 12px;border-radius:6px;display:flex;justify-content:space-between;background:${!switchedToLocal ? '#161615' : 'transparent'};color:${!switchedToLocal ? '#eeede7' : 'var(--ink)'};font-size:13.5px;">
                <span><strong>DeepSeek-V4.1-Flash</strong> · 云端高速推理</span><span class="mono" style="font-size:11px;">${!switchedToLocal ? '当前' : '切换'}</span>
              </div>
              <div style="padding:10px 12px;border-radius:6px;margin-top:4px;display:flex;justify-content:space-between;background:${switchedToLocal ? '#161615' : 'transparent'};color:${switchedToLocal ? '#eeede7' : 'var(--ink)'};font-size:13.5px;">
                <span><strong>Qwen3-8B-Q4_K_M</strong> · Ollama / 本地 GGUF</span><span class="mono" style="font-size:11px;">${switchedToLocal ? '当前' : '切换'}</span>
              </div>
            </div>`;
          setCursor(true, lerp(610, 610, 0), lerp(820, 748, (t - 36.8) / 0.9), t >= 37.8 && t <= 38.05);
        } else if (showSlashPop) {
          pillModel.style.background = 'var(--paper)';
          pillModel.style.color = 'var(--ink)';
          pillSkill.style.background = '#161615';
          pillSkill.style.color = '#eeede7';
          const typed = '/grill-me 帮我评审一下毕业设计架构'.slice(0, Math.floor((t - 39.0) * 14));
          compText.innerHTML = `<span class="mono" style="font-weight:600;">${typed}</span><span style="color:var(--signal);">|</span>`;
          popSlot.innerHTML = `
            <div style="background:var(--paper-elev);border:1.5px solid var(--line-strong);border-radius:10px;padding:12px;box-shadow:0 16px 36px rgba(0,0,0,0.14);width:560px;">
              <div class="mono" style="font-size:11px;color:var(--ink-3);padding:4px 8px 8px;">SLASH COMMANDS &amp; SKILLS</div>
              <div style="padding:9px 12px;border-radius:6px;background:#161615;color:#eeede7;display:flex;justify-content:space-between;font-size:13.5px;">
                <span><code class="mono">/grill-me</code> · 深度方案质询与设计收敛</span><span class="mono" style="font-size:11px;color:var(--signal);">SKILL</span>
              </div>
              <div style="padding:9px 12px;display:flex;justify-content:space-between;font-size:13.5px;">
                <span><code class="mono">/plan</code> · 分步规划模式，先给方案再执行</span><span class="mono" style="font-size:11px;color:var(--ink-3);">BUILTIN</span>
              </div>
              <div style="padding:9px 12px;display:flex;justify-content:space-between;font-size:13.5px;">
                <span><code class="mono">/screen</code> · 全屏 / 框选截屏视觉识错</span><span class="mono" style="font-size:11px;color:var(--ink-3);">VISION</span>
              </div>
            </div>`;
          setCursor(false);
        } else {
          popSlot.innerHTML = '';
          setCursor(false);
        }
      }
      return;
    }

    /* ---------- ACT 5 (42-54s): Vision Screen Snip -> .md Report + Isolated Browser ---------- */
    if (t < 54) {
      updateSidebarSlider(0, 0);
      document.getElementById('st-crumb-title').textContent = '排查 TypeError 报错并修复';
      document.getElementById('insp-model').textContent = 'DeepSeek';
      document.getElementById('st-foot-model').textContent = 'FemmeSoule · DeepSeek-Flash';
      setCursor(false);

      if (t < 46.2) {
        // Region Snip Crosshair on Code Error
        reportSlot.innerHTML = '<span style="color:var(--ink-3);">正在视觉采集报错...</span>';
        tracesEl.innerHTML = `
          <div class="mini-term-row"><span><span class="dot-sq sig"></span> capture_screen</span><span style="color:var(--on-dark-muted);">running</span></div>
        `;
        const snipP = easeOutCubic((t - 43.2) / 1.4);
        const boxW = Math.round(lerp(60, 740, snipP));
        const boxH = Math.round(lerp(40, 220, snipP));
        setStudioBody(
          'act5-snip',
          `<div style="flex:1;position:relative;background:#141413;color:#eeede7;padding:32px 36px;font-family:var(--mono);display:flex;flex-direction:column;gap:16px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:13px;color:var(--on-dark-2);">04 / ONE-CLICK VISION DIAGNOSIS · <strong style="color:var(--signal);">Alt + Shift + X 框选截图识错</strong></span>
              <span style="padding:4px 10px;border-radius:4px;background:rgba(240,90,40,0.18);color:var(--signal);font-size:11.5px;">REGION SNIP ACTIVE</span>
            </div>
            <div style="background:#1c1c1a;border:1px solid rgba(238,237,231,0.12);border-radius:10px;padding:24px;font-size:14.5px;line-height:1.8;">
              <div style="color:#7d7b74;">$ npm run dev — Vite + TypeScript Console</div>
              <div style="color:#fca5a5;margin-top:10px;font-weight:600;">Uncaught TypeError: Cannot read properties of undefined (reading 'trim')</div>
              <div style="color:#f87171;">&nbsp;&nbsp;at parseConfigValue (src/utils/parser.ts:42:19)</div>
              <div style="color:#f87171;">&nbsp;&nbsp;at loadUserWorkspace (src/main/config.ts:118:11)</div>
              <div style="color:#b4b2aa;margin-top:10px;">[Isolated Edge Profile] Console captured 1 error · Zero personal cookies touched</div>
            </div>
            <div id="act5-snip-rect" style="position:absolute;left:56px;top:108px;border:2px solid var(--signal);background:rgba(240,90,40,0.09);box-shadow:0 0 0 9999px rgba(0,0,0,0.34);pointer-events:none;">
              <span style="position:absolute;top:-26px;left:0;background:var(--signal);color:#fff;font-size:11px;padding:2px 8px;border-radius:3px;">SNIP · 740 × 220 PX · 发送诊断</span>
            </div>
          </div>`
        );
        const rect = document.getElementById('act5-snip-rect');
        if (rect) {
          rect.style.width = `${boxW}px`;
          rect.style.height = `${boxH}px`;
        }
      } else {
        // Diagnosis Stream + Perforated .md Report Ticket + Isolated Browser Badge
        const showReport = t >= 49.4;
        reportSlot.innerHTML = showReport
          ? `<div style="padding:9px 11px;border-radius:6px;background:var(--ink);color:var(--on-dark);font-family:var(--mono);font-size:11.5px;">📄 2026-12-30_报错解析.md</div>`
          : '<span style="color:var(--ink-3);">正在生成诊断文档...</span>';
        tracesEl.innerHTML = `
          <div class="mini-term-row"><span><span class="dot-sq ok"></span> capture_screen</span><span style="color:var(--on-dark-muted);">186ms</span></div>
          <div class="mini-term-row"><span><span class="dot-sq ok"></span> write_report_md</span><span style="color:var(--on-dark-muted);">22ms</span></div>
          <div class="mini-term-row"><span><span class="dot-sq ok"></span> browser_inspect</span><span style="color:var(--on-dark-muted);">410ms</span></div>
        `;
        setStudioBody(
          'act5-report',
          `<div style="flex:1;padding:28px 42px;display:flex;flex-direction:column;gap:18px;">
            <div style="align-self:flex-end;background:var(--paper-elev);border:1px solid var(--line-strong);padding:12px 18px;border-radius:18px;font-size:15px;display:flex;flex-direction:column;gap:6px;">
              <div class="mono" style="font-size:11px;color:var(--ink-3);">📎 屏幕截图 (740×220)</div>
              <div>帮我识别截图报错原因，并检查本地前端控制台</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:12px;">
              <div class="mono" style="font-size:12px;color:var(--ink-3);">用时 1.4s · 调用 2 项工具 (capture_screen · browser_inspect)</div>
              <div style="font-size:15.5px;line-height:1.7;color:var(--ink);">
                已定位根因：<code>src/utils/parser.ts:42</code> 在配置项缺省时直接对 <code>undefined</code> 调用 <code>.trim()</code>。<br />
                完整堆栈拆解与 3 步修复方案较长，已自动归档至工作区 Markdown 报告；同时已在独立 Profile 隔离浏览器验证前端无其余报错。
              </div>
              <div id="act5-report-card" style="opacity:0;transform:translateY(14px);display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-radius:10px;background:var(--paper-elev);border:1.5px solid var(--line-strong);box-shadow:0 10px 26px rgba(0,0,0,0.06);">
                <div style="display:flex;flex-direction:column;gap:4px;">
                  <span class="mono" style="font-size:11px;color:var(--ok);">REPORT · MARKDOWN GENERATED</span>
                  <strong style="font-size:16px;">DragonPet-Reports / 2026-12-30_报错解析.md</strong>
                </div>
                <div style="display:flex;gap:8px;padding-left:18px;border-left:1px dashed var(--line-dashed);">
                  <div class="split-btn" style="font-size:12px;"><span class="sb" style="padding:8px 12px;">VS CODE</span><span class="sb dot" style="padding:8px 12px;">一键打开</span></div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:12px;padding:12px 16px;border-radius:8px;background:var(--ink);color:var(--on-dark);font-family:var(--mono);font-size:12.5px;">
                <span class="dot-sq ok"></span>
                <span>ISOLATED BROWSER · Microsoft Edge 独立 Profile 运行中 · 零 Cookie 污染</span>
              </div>
            </div>
          </div>`
        );
        const rc = document.getElementById('act5-report-card');
        if (rc && showReport) {
          const rp = easeOutCubic((t - 49.4) / 0.45);
          rc.style.opacity = String(rp);
          rc.style.transform = `translateY(${(1 - rp) * 14}px)`;
        }
      }
      return;
    }

    /* ---------- ACT 6 (54-66s): Approval Ticket + Guardrail Hard-Block + Mode Odometer ---------- */
    reportSlot.innerHTML = `<div style="padding:9px 11px;border-radius:6px;background:var(--ink);color:var(--on-dark);font-family:var(--mono);font-size:11.5px;">📄 2026-12-30_报错解析.md</div>`;
    if (t < 58.6) {
      updateSidebarSlider(0, 0);
      document.getElementById('st-crumb-title').textContent = '工作区交互审批';
      document.getElementById('insp-policy').textContent = '工作区审批';
      const approved = t >= 57.8;
      tracesEl.innerHTML = `
        <div class="mini-term-row"><span><span class="dot-sq ${approved ? 'ok' : 'sig'}"></span> edit (parser.ts)</span><span style="color:var(--on-dark-muted);">${approved ? '19ms' : 'waiting'}</span></div>
        <div class="mini-term-row"><span><span class="dot-sq ok"></span> capture_screen</span><span style="color:var(--on-dark-muted);">186ms</span></div>
      `;
      setStudioBody(
        'act6-approve',
        `<div style="flex:1;padding:30px 42px;display:flex;flex-direction:column;justify-content:center;gap:22px;">
          <div>
            <span class="mono" style="font-size:12px;color:var(--ink-3);letter-spacing:0.1em;">05 / WORKSPACE INTERACTIVE APPROVAL</span>
            <h2 style="font-size:32px;font-weight:600;letter-spacing:-0.03em;margin-top:6px;">写文件 / 跑命令前逐条确认，绝不越权</h2>
          </div>
          <div style="position:relative;display:grid;grid-template-columns:1fr 260px;background:var(--ink);color:var(--on-dark);border-radius:14px;overflow:hidden;box-shadow:0 20px 48px rgba(0,0,0,0.22);">
            <div style="padding:24px 26px;border-right:1.5px dashed var(--line-dark-dashed);display:flex;flex-direction:column;gap:14px;">
              <div class="mono" style="display:flex;justify-content:space-between;font-size:12px;">
                <span><span class="dot-sq ${approved ? 'ok' : 'sig'}"></span> APPROVAL · 工作区变更 <code style="color:var(--signal);margin-left:8px;">edit</code></span>
                <span id="act6-ap-badge" style="color:${approved ? '#4ade80' : '#f4a261'};">${approved ? 'APPROVED ✓' : 'WAITING'}</span>
              </div>
              <div style="background:rgba(238,237,231,0.06);border:1px solid var(--line-dark);border-radius:6px;padding:14px 16px;font-family:var(--mono);font-size:13.5px;line-height:1.7;">
                <div style="color:var(--on-dark-muted);">path: D:\\biyesheji\\src\\utils\\parser.ts</div>
                <div style="color:#fca5a5;">- return raw.trim();</div>
                <div style="color:#86efac;">+ return (raw ?? '').trim();</div>
              </div>
            </div>
            <div style="padding:24px 22px;display:flex;flex-direction:column;justify-content:center;gap:10px;">
              <div id="act6-ap-btn" class="split-btn on-dark ${t >= 57.55 && t <= 57.82 ? 'pressed' : ''}" style="width:100%;font-size:13px;">
                <span class="sb" style="padding:10px 12px;">✓</span>
                <span class="sb dot" style="flex:1;padding:10px 12px;">${approved ? '已允许写入' : '允许本次'}</span>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-family:var(--mono);font-size:11.5px;text-align:center;">
                <span style="padding:8px;border-radius:4px;border:1px solid var(--line-dark);color:var(--on-dark-2);">信任本会话</span>
                <span style="padding:8px;border-radius:4px;border:1px solid var(--line-dark);color:#fca5a5;">拒绝</span>
              </div>
            </div>
          </div>
        </div>`
      );
      const cp = easeInOutCubic((t - 55.6) / 1.8);
      setCursor(t >= 55.4 && t <= 58.3, lerp(920, 1275, cp), lerp(680, 520, cp), t >= 57.55 && t <= 57.82);
    } else {
      // Dark Terminal TRACE.LOG with Hard-Block Guardrail + Video 3 Mode Odometer Toggle
      const navSlide = easeInOutCubic((t - 58.6) / 0.36);
      updateSidebarSlider(navSlide * 6, t >= 58.78 ? 6 : 0);
      document.getElementById('st-crumb-title').textContent = '工具日志与安全护栏';
      const showBlock = t >= 60.6;
      const isDraft = t >= 63.1;
      document.getElementById('insp-policy').textContent = isDraft ? '保守草稿' : '工作区审批';
      document.getElementById('st-cmd-mode').textContent = isDraft ? 'DRAFT ONLY' : 'APPROVAL';

      tracesEl.innerHTML = `
        <div class="mini-term-row"><span><span class="dot-sq err"></span> rm -rf / (BLOCKED)</span><span style="color:#fca5a5;">0ms</span></div>
        <div class="mini-term-row"><span><span class="dot-sq err"></span> ../../system.ini</span><span style="color:#fca5a5;">0ms</span></div>
        <div class="mini-term-row"><span><span class="dot-sq ok"></span> edit (parser.ts)</span><span style="color:var(--on-dark-muted);">19ms</span></div>
      `;

      // Mechanical odometer roll from 28 -> 17 at t=63.1..63.8
      let odoDisplay = '28';
      if (t >= 63.1 && t < 63.75) {
        const seq = ['28', '35', '19', '42', '18', '17'];
        odoDisplay = seq[Math.min(seq.length - 1, Math.floor(((t - 63.1) / 0.65) * seq.length))];
      } else if (t >= 63.75) {
        odoDisplay = '17';
      }

      setStudioBody(
        'act6-guard',
        `<div style="flex:1;padding:24px 36px;display:flex;flex-direction:column;gap:18px;">
          <div style="background:var(--ink-term);color:var(--on-dark);border-radius:12px;overflow:hidden;border:1px solid rgba(22,22,21,0.3);">
            <div style="padding:11px 18px;background:#1e1e1c;border-bottom:1px solid var(--line-dark);display:flex;justify-content:space-between;font-family:var(--mono);font-size:12px;">
              <span><span class="dot-sq ok"></span> TRACE.LOG · OPENCODE PLUGIN GUARDRAIL AUDIT</span>
              <span style="color:var(--on-dark-muted);">LIVE STREAM</span>
            </div>
            <div style="padding:16px 18px;display:flex;flex-direction:column;gap:10px;font-family:var(--mono);font-size:13px;">
              <div style="padding:11px 14px;border-radius:6px;background:rgba(39,174,96,0.1);border:1px solid rgba(39,174,96,0.28);display:flex;justify-content:space-between;">
                <span>[OK] edit · D:\\biyesheji\\src\\utils\\parser.ts · 用户已审批</span><span style="color:#6ee7b7;">19 ms</span>
              </div>
              <div id="act6-block-1" style="opacity:0;padding:11px 14px;border-radius:6px;background:rgba(224,67,67,0.16);border:1px solid rgba(224,67,67,0.42);display:flex;justify-content:space-between;color:#fecaca;">
                <span>[BLOCKED] edit · ../../Windows/system.ini · 越界路径硬拦截</span><span style="color:#fca5a5;">DENIED</span>
              </div>
              <div id="act6-block-2" style="opacity:0;padding:11px 14px;border-radius:6px;background:rgba(224,67,67,0.16);border:1px solid rgba(224,67,67,0.42);display:flex;justify-content:space-between;color:#fecaca;">
                <span>[BLOCKED] shell · rm -rf / · 高危破坏命令硬拦截</span><span style="color:#fca5a5;">DENIED</span>
              </div>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:190px 1fr;background:var(--ink);color:var(--on-dark);border-radius:12px;padding:20px 26px;align-items:center;gap:24px;">
            <div style="border-right:1px dashed var(--line-dark-dashed);padding-right:20px;">
              <div class="mono" style="font-size:11px;color:var(--on-dark-muted);">ACTIVE TOOLS</div>
              <div id="act6-odo" class="tnum" style="font-size:54px;font-weight:600;letter-spacing:-0.05em;line-height:1.05;">28</div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;">
              <div>
                <div class="mono" style="font-size:11px;color:var(--signal);">DUAL SECURITY MODE · 一键切换</div>
                <div id="act6-mode-txt" style="font-size:17px;margin-top:6px;">工作区交互审批（默认 · 写操作弹窗确认）</div>
              </div>
              <div style="position:relative;display:grid;grid-template-columns:120px 120px;padding:4px;border-radius:6px;border:1px solid var(--line-dark);background:rgba(238,237,231,0.06);font-family:var(--mono);font-size:12px;text-align:center;">
                <div id="act6-seg-thumb" style="position:absolute;top:4px;bottom:4px;left:4px;width:116px;border-radius:4px;background:var(--paper);"></div>
                <span id="act6-seg-l" style="position:relative;z-index:1;padding:8px 0;color:var(--ink);font-weight:700;">工作区审批</span>
                <span id="act6-seg-r" style="position:relative;z-index:1;padding:8px 0;color:var(--on-dark-muted);">保守草稿</span>
              </div>
            </div>
          </div>
        </div>`
      );

      if (showBlock) {
        const bp = easeOutCubic((t - 60.6) / 0.35);
        document.getElementById('act6-block-1').style.opacity = String(bp);
        document.getElementById('act6-block-2').style.opacity = String(clamp01((t - 60.8) / 0.35));
      }
      document.getElementById('act6-odo').textContent = odoDisplay;
      const thumbP = isDraft ? easeInOutCubic((t - 63.1) / 0.32) : 0;
      document.getElementById('act6-seg-thumb').style.transform = `translate3d(${thumbP * 120}px, 0, 0)`;
      document.getElementById('act6-seg-l').style.color = thumbP > 0.5 ? 'var(--on-dark-muted)' : 'var(--ink)';
      document.getElementById('act6-seg-r').style.color = thumbP > 0.5 ? 'var(--ink)' : 'var(--on-dark-muted)';
      document.getElementById('act6-mode-txt').textContent = isDraft
        ? '保守草稿模式（禁终端 · 仅写专属草稿箱）'
        : '工作区交互审批（默认 · 写操作弹窗确认）';

      const cp2 = easeInOutCubic((t - 62.0) / 1.0);
      setCursor(t >= 61.8 && t <= 63.6, lerp(1100, 1410, cp2), lerp(680, 625, cp2), t >= 62.98 && t <= 63.18);
    }
  }

  /* ===================== MASTER FRAME RENDERER: renderAt(t) ===================== */
  function renderAt(t) {
    // 1. Bottom Cinema Chapter Bar
    const chBounds = [0, 8, 19, 30, 42, 54, 66, 74, 80];
    let chIdx = 0;
    for (let i = 0; i < 8; i++) {
      if (t >= chBounds[i]) chIdx = i;
    }
    document.getElementById('chapter-progress').style.width = `${clamp01(t / DURATION) * 100}%`;
    document.querySelectorAll('#chapter-items span').forEach((sp, i) => {
      sp.classList.toggle('active', i === chIdx);
    });
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = String(Math.floor(t % 60)).padStart(2, '0');
    document.getElementById('chapter-clock').textContent = `${mm}:${ss} / 01:20`;

    // Hide chapter bar on Win11 desktop? Keep it docked neatly OR shift Win11 taskbar slightly?
    // Even cleaner: hide chapter bar during Win11 desktop acts (8-30s) so the real Win11 taskbar sits cleanly at bottom!
    const chBar = document.getElementById('chapter-bar');
    chBar.style.display = t >= 8 && t < 30 ? 'none' : 'flex';

    // 2. Active Section Visibility
    const showAct = (id) => {
      ['act-1', 'act-23', 'act-456', 'act-7', 'act-8'].forEach((a) => {
        document.getElementById(a).classList.toggle('visible', a === id);
      });
    };

    if (t < 8) {
      /* ---------- ACT 1 (0-8s) ---------- */
      showAct('act-1');
      setCursor(false);
      drawOrbital('orbital-1', t, 1.5);
      const copyP = easeOutCubic(t / 0.85);
      const copyEl = document.getElementById('act1-copy');
      copyEl.style.opacity = String(copyP);
      copyEl.style.transform = `translate3d(0, ${(1 - copyP) * 28}px, 0)`;

      const numP = easeOutCubic((t - 0.5) / 1.4);
      document.getElementById('act1-tools').textContent = String(Math.round(numP * 28)).padStart(2, '0');
      document.getElementById('act1-skills').textContent = String(Math.round(numP * 24)).padStart(2, '0');
    } else if (t < 30) {
      /* ---------- ACT 2 & 3 (8-30s): WIN11 DESKTOP + PET + BROWSER ---------- */
      showAct('act-23');
      const isAct3 = t >= 19.0;

      // Telemetry ticks
      document.getElementById('pet-tele-text').textContent = `CPU ${(13.8 + Math.sin(t * 1.1) * 1.4).toFixed(1)}% · MEM 56.8% · 10:42`;

      // Pet animation clip selection
      let petClip = 'idle';
      if (t >= 10.2 && t < 11.4) petClip = 'blink';
      else if (t >= 16.6 && t < 19.0) petClip = 'wave';
      else if (t >= 19.0 && t < 22.4) petClip = 'happy';
      else if (t >= 22.4 && t < 26.8) petClip = 'cheer';
      else if (t >= 26.8) petClip = 'happy';
      drawPetSprite('pet-canvas-23', petClip, t);

      // Act 2 Callout & Voice Card
      document.getElementById('act2-callout').style.display = isAct3 ? 'none' : 'flex';
      const voiceCard = document.getElementById('act2-voice-card');
      const chatPanel = document.getElementById('pet-chat-panel');
      const speechEl = document.getElementById('pet-speech');
      const chromeWin = document.getElementById('act3-chrome');
      const act3Callout = document.getElementById('act3-callout');

      if (!isAct3) {
        chromeWin.style.display = 'none';
        act3Callout.style.display = 'none';
        setCursor(false);

        const voiceVisible = t >= 11.8 && t < 17.6;
        voiceCard.style.display = voiceVisible ? 'flex' : 'none';
        if (voiceVisible) {
          const vp = easeOutCubic((t - 11.8) / 0.35);
          voiceCard.style.opacity = String(vp);
          voiceCard.style.transform = `translate3d(0, ${(1 - vp) * 18}px, 0)`;

          const phrase = '“帮我打开 B站，顺便 20 分钟后提醒我喝水”';
          const typedLen = Math.floor(clamp01((t - 12.2) / 3.2) * phrase.length);
          document.getElementById('act2-voice-text').textContent = phrase.slice(0, typedLen);

          // Animate 24 audio waveform bars deterministically
          const barsWrap = document.getElementById('act2-wave-bars');
          if (barsWrap.children.length === 0) {
            for (let b = 0; b < 28; b++) {
              const div = document.createElement('div');
              div.className = 'wave-bar';
              barsWrap.appendChild(div);
            }
          }
          const speaking = t >= 12.1 && t <= 16.0;
          Array.from(barsWrap.children).forEach((bar, idx) => {
            const h = speaking
              ? 8 + Math.abs(Math.sin(t * 14 + idx * 0.65) * Math.cos(t * 5 - idx * 0.3)) * 34
              : 5;
            bar.style.height = `${h}px`;
            bar.style.background = speaking && idx % 5 === 0 ? 'var(--signal)' : 'var(--paper)';
          });
        }

        // Pet Chat Panel pops at 13.0s
        const showChat = t >= 13.0 && t < 17.0;
        chatPanel.style.display = showChat ? 'flex' : 'none';
        if (showChat) {
          const txt = '帮我打开 B站，顺便 20 分钟后提醒我喝水';
          const n = Math.floor(clamp01((t - 13.1) / 2.6) * txt.length);
          document.getElementById('pet-chat-input').textContent = txt.slice(0, n);
        }

        // Pet Speech Bubble pops at 16.8s
        const showSp = t >= 16.8;
        speechEl.style.display = showSp ? 'flex' : 'none';
        if (showSp) {
          document.getElementById('pet-tool-tag').textContent = 'open_whitelisted_app → create_reminder';
          document.getElementById('pet-speech-txt').textContent =
            '收到！正在通过白名单启动浏览器打开 B站，并已为你设定 20 分钟喝水提醒～';
        }
      } else {
        /* ---------- ACT 3 (19-30s): CHROME -> BILIBILI LAUNCH ---------- */
        voiceCard.style.display = 'none';
        chatPanel.style.display = 'none';
        chromeWin.style.display = 'block';
        act3Callout.style.display = 'flex';

        const popP = easeOutCubic((t - 19.0) / 0.55);
        chromeWin.style.opacity = String(popP);
        chromeWin.style.transform = `scale(${lerp(0.88, 1, popP)}) translate3d(0, ${(1 - popP) * 32}px, 0)`;

        // URL typing 20.4 - 22.1s, then crossfade to Bilibili at 22.4s!
        const urlBox = document.getElementById('chrome-url-box');
        const biliImg = document.getElementById('chrome-bili-img');
        if (t >= 20.3 && t < 22.5) {
          urlBox.style.display = 'flex';
          const url = 'https://www.bilibili.com';
          urlBox.textContent = url.slice(0, Math.floor(clamp01((t - 20.3) / 1.5) * url.length)) + '|';
          biliImg.style.opacity = '0';
        } else if (t >= 22.5) {
          urlBox.style.display = 'none';
          biliImg.style.opacity = String(easeOutCubic((t - 22.5) / 0.45));
        } else {
          urlBox.style.display = 'none';
          biliImg.style.opacity = '0';
        }

        // Pet stays Always-On-Top cheering
        speechEl.style.display = 'flex';
        document.getElementById('pet-tool-tag').textContent =
          t >= 22.5 ? '✓ bilibili.com 已打开 · 番茄钟 19:58' : '正在跳转白名单网址...';
        document.getElementById('pet-speech-txt').textContent =
          t >= 22.5
            ? '哔哩哔哩已经打开啦！我会一直在右下角陪着你，到点准时提醒喝水哦～'
            : '正在启动 Chrome 并跳转至安全白名单网址 bilibili.com...';
        setCursor(false);
      }
    } else if (t < 66) {
      /* ---------- ACTS 4-6 (30-66s): STUDIO WORKBENCH ---------- */
      showAct('act-456');
      renderStudioActs(t);
    } else if (t < 74) {
      /* ---------- ACT 7 (66-74s): ARCHITECTURE OVERVIEW ---------- */
      showAct('act-7');
      setCursor(false);
      const localT = t - 66;
      const cards = document.querySelectorAll('#arch-grid .arch-card');
      cards.forEach((c, i) => {
        const p = easeOutCubic((localT - i * 0.14) / 0.55);
        c.style.opacity = String(p);
        c.style.transform = `translate3d(0, ${(1 - p) * 26}px, 0)`;
      });
    } else {
      /* ---------- ACT 8 (74-80s): OUTRO ---------- */
      showAct('act-8');
      setCursor(false);
      const localT = t - 74;
      drawOrbital('orbital-8', localT + 2.0, 0.9);
      drawPetSprite('pet-canvas-8', localT < 2.6 ? 'happy' : 'wave', t);
    }

    // 3. Top-most Video 5 ASCII Pixel-Block Dissolve Overlay
    drawAsciiTransitions(t);
  }

  async function prepareScene() {
    bakeOrbitalAssets();
    initAsciiOverlay();

    const res = await fetch('./assets/sprites-manifest.json');
    spriteManifest = await res.json();

    await Promise.all(
      Object.entries(spriteManifest).map(
        ([key, meta]) =>
          new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => {
              sprites[key] = img;
              resolve();
            };
            img.onerror = reject;
            img.src = meta.file;
          })
      )
    );

    // Wait for Chrome/Bilibili screenshots to finish decoding
    const staticImgs = Array.from(document.querySelectorAll('img'));
    await Promise.all(
      staticImgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              img.onload = resolve;
              img.onerror = resolve;
            })
      )
    );

    renderAt(0);
    return true;
  }

  window.prepareScene = prepareScene;
  window.renderAt = renderAt;
})();
