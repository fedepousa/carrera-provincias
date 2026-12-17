(() => {
  const { Engine, World, Bodies, Body, Common, Vertices } = Matter;
  if (window.decomp) {
    Common.setDecomp(window.decomp);
  }

  // Constantes de física y escala
  const PX_PER_METER = 50;
  const FINISH_METERS = 150;
  const FINISH_X = FINISH_METERS * PX_PER_METER;
  const TARGET_NORM_AREA = 4200; // Área objetivo en px² cuando se normaliza
  const REAL_SCALE_MULT = 0.55;  // Factor para escala real en pantalla
  const MIN_SIZE_PX = 14;        // Piso mínimo para que CABA no atraviese el suelo

  // Filtros de colisión: todas chocan con la pista, pero nunca entre sí
  const CAT_GROUND = 0x0001;
  const CAT_PROVINCE = 0x0002;

  // Elementos del DOM
  const canvas = document.getElementById("race-canvas");
  const ctx = canvas.getContext("2d");
  const modeSelect = document.getElementById("mode-select");
  const normalizeToggle = document.getElementById("normalize-toggle");
  const spinSlider = document.getElementById("spin-slider");
  const spinVal = document.getElementById("spin-val");
  const slopeSlider = document.getElementById("slope-slider");
  const slopeVal = document.getElementById("slope-val");
  const restartBtn = document.getElementById("restart-btn");
  const pauseBtn = document.getElementById("pause-btn");
  const leaderboardEl = document.getElementById("leaderboard");
  const raceStatusEl = document.getElementById("race-status");
  const cameraLabelEl = document.getElementById("camera-label");
  const followLeaderBtn = document.getElementById("follow-leader-btn");

  // Estado global
  let rawProvinces = [];
  let engine = null;
  let racers = [];
  let trackPoints = [];
  let isPaused = false;
  let elapsedSec = 0;
  let followedName = null;
  let camera = { x: 0, y: 0 };
  let animId = null;

  // Paleta distinguible para 24 provincias
  function colorForIndex(i, total) {
    const hue = Math.round((i * 360) / total);
    const sat = i % 2 === 0 ? 78 : 65;
    const light = i % 3 === 0 ? 58 : 50;
    return `hsl(${hue}, ${sat}%, ${light}%)`;
  }

  // Área con fórmula de Gauss (shoelace)
  function polygonArea(pts) {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      sum += x1 * y2 - x2 * y1;
    }
    return Math.abs(sum) / 2;
  }

  function polygonBounds(pts) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { w: maxX - minX, h: maxY - minY };
  }

  // Construye una colina cuya pendiente disminuye progresivamente hasta llegar a 0°
  function buildTrack(initialSlopeDeg) {
    const bodies = [];
    const points = [{ x: -400, y: -Math.tan((initialSlopeDeg * Math.PI) / 180) * 400 }];
    let x = 0;
    let y = 0;
    points.push({ x, y });

    // 1. Tramo en bajada: 20 segmentos de 350px (7000px = 140m) reduciendo la pendiente
    const hillSegments = 20;
    const segLen = 350;
    for (let i = 0; i < hillSegments; i++) {
      const progress = i / hillSegments;
      const angleDeg = initialSlopeDeg * (1 - progress);
      const rad = (angleDeg * Math.PI) / 180;
      const nx = x + Math.cos(rad) * segLen;
      const ny = y + Math.sin(rad) * segLen;
      points.push({ x: nx, y: ny });
      x = nx;
      y = ny;
    }

    // 2. Llano largo (300m) para que frenen por fricción
    const flatSegments = 30;
    for (let i = 0; i < flatSegments; i++) {
      x += 500;
      points.push({ x, y });
    }

    // Convertir cada segmento en un bloque estático de Matter.js
    const thickness = 80;
    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      const cx = (p1.x + p2.x) / 2 - Math.sin(angle) * (thickness / 2);
      const cy = (p1.y + p2.y) / 2 + Math.cos(angle) * (thickness / 2);

      const seg = Bodies.rectangle(cx, cy, len + 6, thickness, {
        isStatic: true,
        angle,
        friction: 0.65,
        restitution: 0.2,
        collisionFilter: {
          category: CAT_GROUND,
          mask: CAT_PROVINCE
        }
      });
      bodies.push(seg);
    }

    return { bodies, points };
  }

  function getTrackYAt(targetX) {
    for (let i = 0; i < trackPoints.length - 1; i++) {
      const p1 = trackPoints[i];
      const p2 = trackPoints[i + 1];
      if (targetX >= p1.x && targetX <= p2.x) {
        const t = (targetX - p1.x) / (p2.x - p1.x || 1);
        return p1.y + t * (p2.y - p1.y);
      }
    }
    const last = trackPoints[trackPoints.length - 1];
    return last ? last.y : 0;
  }

  function startRace() {
    if (!rawProvinces.length) return;

    isPaused = false;
    pauseBtn.textContent = "Pausar";
    elapsedSec = 0;
    raceStatusEl.textContent = "En curso";
    raceStatusEl.classList.remove("finished");

    engine = Engine.create({
      gravity: { x: 0, y: 1.1 }
    });

    const initialSlope = Number(slopeSlider.value);
    const initialSpin = Number(spinSlider.value);
    const normalize = normalizeToggle.checked;

    const track = buildTrack(initialSlope);
    trackPoints = track.points;
    World.add(engine.world, track.bodies);

    racers = [];
    const startX = 80;
    const groundY = getTrackYAt(startX);

    rawProvinces.forEach((prov, idx) => {
      const area = polygonArea(prov.vertices) || 1;
      const bounds = polygonBounds(prov.vertices);

      let scale = REAL_SCALE_MULT;
      if (normalize) {
        scale = Math.sqrt(TARGET_NORM_AREA / area);
      } else {
        const maxDim = Math.max(bounds.w, bounds.h) * scale;
        if (maxDim < MIN_SIZE_PX) {
          scale = MIN_SIZE_PX / Math.max(bounds.w, bounds.h, 1);
        }
      }

      const scaledVerts = prov.vertices.map(([vx, vy]) => ({
        x: vx * scale,
        y: vy * scale
      }));

      // Altura de suelta justa para que arranquen apoyadas cerca del suelo
      const halfH = (bounds.h * scale) / 2;
      const startY = groundY - halfH - 25;

      let body = Bodies.fromVertices(
        startX,
        startY,
        [scaledVerts],
        {
          friction: 0.55,
          frictionStatic: 0.65,
          frictionAir: 0.0025,
          restitution: 0.25,
          density: 0.002,
          collisionFilter: {
            category: CAT_PROVINCE,
            mask: CAT_GROUND
          }
        },
        true
      );

      // Fallback defensivo si algún polígono degenera
      if (!body) {
        body = Bodies.circle(startX, startY, Math.max(halfH, 10), {
          friction: 0.55,
          frictionAir: 0.0025,
          restitution: 0.25,
          collisionFilter: { category: CAT_PROVINCE, mask: CAT_GROUND }
        });
      }

      // Empujón rotacional + leve velocidad horizontal inicial
      Body.setAngularVelocity(body, initialSpin);
      Body.setVelocity(body, { x: initialSpin * 16, y: 0 });

      World.add(engine.world, body);

      racers.push({
        name: prov.nombre,
        color: colorForIndex(idx, rawProvinces.length),
        body,
        status: "running", // running | finished | stopped | dnf
        finishTime: null,
        stillTimer: 0,
        maxX: startX
      });
    });

    camera.x = startX;
    camera.y = groundY - 80;
    renderLeaderboard();
  }

  function updateSimulation(dt) {
    if (isPaused || !engine) return;

    Engine.update(engine, dt * 1000);
    elapsedSec += dt;

    const mode = modeSelect.value;
    let activeCount = 0;

    for (const r of racers) {
      if (r.body.position.x > r.maxX) {
        r.maxX = r.body.position.x;
      }

      if (r.status === "running") {
        // Chequeo de meta fija
        if (mode === "finish" && r.body.position.x >= FINISH_X) {
          r.status = "finished";
          r.finishTime = elapsedSec;
          continue;
        }

        // Chequeo de atascamiento / frenado (tras 1.5s de gracia inicial)
        const speed = Math.hypot(r.body.velocity.x, r.body.velocity.y);
        const angSpeed = Math.abs(r.body.angularVelocity);

        if (elapsedSec > 1.5 && speed < 0.18 && angSpeed < 0.012) {
          r.stillTimer += dt;
          if (r.stillTimer >= 1.2) {
            r.status = mode === "finish" ? "dnf" : "stopped";
            Body.setStatic(r.body, true);
          } else {
            activeCount++;
          }
        } else {
          r.stillTimer = 0;
          activeCount++;
        }
      }
    }

    if (activeCount === 0 && racers.length > 0) {
      raceStatusEl.textContent = "Finalizada";
      raceStatusEl.classList.add("finished");
    }
  }

  function getSortedRacers() {
    const mode = modeSelect.value;
    return [...racers].sort((a, b) => {
      if (mode === "finish") {
        // Primero las que llegaron (por menor tiempo), luego las demás por distancia
        if (a.status === "finished" && b.status === "finished") {
          return a.finishTime - b.finishTime;
        }
        if (a.status === "finished") return -1;
        if (b.status === "finished") return 1;
      }
      return b.body.position.x - a.body.position.x;
    });
  }

  function updateCamera() {
    if (!racers.length) return;
    let target = null;

    if (followedName) {
      target = racers.find((r) => r.name === followedName);
    }
    if (!target) {
      const sorted = getSortedRacers();
      // Seguir al líder que aún esté corriendo, o al ganador si terminaron todos
      target = sorted.find((r) => r.status === "running") || sorted[0];
    }

    if (target) {
      camera.x += (target.body.position.x - camera.x) * 0.08;
      camera.y += (target.body.position.y - camera.y) * 0.08;
    }
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Transformación de cámara (el foco queda ligeramente a la izquierda del centro)
    const offsetX = width * 0.42 - camera.x;
    const offsetY = height * 0.56 - camera.y;
    ctx.translate(offsetX, offsetY);

    // 1. Dibujar la colina rellena
    if (trackPoints.length > 1) {
      ctx.beginPath();
      ctx.moveTo(trackPoints[0].x, trackPoints[0].y);
      for (let i = 1; i < trackPoints.length; i++) {
        ctx.lineTo(trackPoints[i].x, trackPoints[i].y);
      }
      const last = trackPoints[trackPoints.length - 1];
      ctx.lineTo(last.x, last.y + 1200);
      ctx.lineTo(trackPoints[0].x, last.y + 1200);
      ctx.closePath();
      ctx.fillStyle = "#1e293b";
      ctx.fill();

      // Línea de superficie
      ctx.beginPath();
      ctx.moveTo(trackPoints[0].x, trackPoints[0].y);
      for (let i = 1; i < trackPoints.length; i++) {
        ctx.lineTo(trackPoints[i].x, trackPoints[i].y);
      }
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // 2. Marcadores de distancia cada 10 metros
    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    const minVisibleX = camera.x - width;
    const maxVisibleX = camera.x + width;
    const startM = Math.max(0, Math.floor(minVisibleX / (PX_PER_METER * 10)) * 10);
    const endM = Math.ceil(maxVisibleX / (PX_PER_METER * 10)) * 10;

    for (let m = startM; m <= endM; m += 10) {
      const mx = m * PX_PER_METER;
      const my = getTrackYAt(mx);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx, my + 16);
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.fillText(`${m}m`, mx, my + 30);
    }

    // 3. Línea de meta (solo en modo Meta fija)
    if (modeSelect.value === "finish") {
      const fy = getTrackYAt(FINISH_X);
      const poleHeight = 260;
      const sq = 12;
      for (let row = 0; row < Math.floor(poleHeight / sq); row++) {
        for (let col = 0; col < 2; col++) {
          ctx.fillStyle = (row + col) % 2 === 0 ? "#f8fafc" : "#0f172a";
          ctx.fillRect(FINISH_X + col * sq, fy - poleHeight + row * sq, sq, sq);
        }
      }
      ctx.fillStyle = "#4ade80";
      ctx.font = "bold 14px system-ui, sans-serif";
      ctx.fillText("META (150m)", FINISH_X + sq, fy - poleHeight - 10);
    }

    // 4. Dibujar cada provincia (carriles superpuestos)
    const sorted = getSortedRacers();
    const leaderName = sorted[0]?.name;

    for (const r of racers) {
      const isFocused = r.name === followedName || (!followedName && r.name === leaderName);
      const isDead = r.status === "dnf" || r.status === "stopped";

      ctx.save();
      ctx.globalAlpha = isFocused ? 0.92 : isDead ? 0.32 : 0.62;

      const parts = r.body.parts.length > 1 ? r.body.parts.slice(1) : r.body.parts;
      ctx.fillStyle = r.color;
      ctx.strokeStyle = isFocused ? "#ffffff" : r.color;
      ctx.lineWidth = isFocused ? 2 : 1;

      for (const part of parts) {
        ctx.beginPath();
        const verts = part.vertices;
        ctx.moveTo(verts[0].x, verts[0].y);
        for (let j = 1; j < verts.length; j++) {
          ctx.lineTo(verts[j].x, verts[j].y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Etiqueta de nombre
      ctx.globalAlpha = isFocused ? 1 : isDead ? 0.5 : 0.85;
      ctx.fillStyle = "#f8fafc";
      ctx.font = isFocused ? "bold 12px system-ui, sans-serif" : "11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(r.name, r.body.position.x, r.body.position.y - 6);

      ctx.restore();
    }

    ctx.restore();
  }

  let lbTick = 0;
  function renderLeaderboard() {
    const sorted = getSortedRacers();
    leaderboardEl.innerHTML = "";

    sorted.forEach((r, idx) => {
      const li = document.createElement("li");
      li.className = "lb-row" + (r.name === followedName ? " selected" : "");

      const meters = Math.max(0, r.body.position.x / PX_PER_METER).toFixed(1);
      let statusHtml = `<span>${meters} m</span>`;
      if (r.status === "finished") {
        statusHtml = `<span class="tag-fin">${r.finishTime.toFixed(2)}s</span>`;
      } else if (r.status === "dnf") {
        statusHtml = `<span class="tag-dnf">DNF (${meters}m)</span>`;
      } else if (r.status === "stopped") {
        statusHtml = `<span class="tag-stop">${meters} m</span>`;
      }

      li.innerHTML = `
        <div class="lb-left">
          <span class="lb-rank">${idx + 1}</span>
          <span class="lb-dot" style="background:${r.color}"></span>
          <span class="lb-name">${r.name}</span>
        </div>
        <div class="lb-right">${statusHtml}</div>
      `;

      li.addEventListener("click", () => {
        followedName = r.name;
        cameraLabelEl.textContent = `Cámara: ${r.name}`;
        followLeaderBtn.classList.remove("hidden");
        renderLeaderboard();
      });

      leaderboardEl.appendChild(li);
    });
  }

  function loop() {
    updateSimulation(1 / 60);
    updateCamera();
    draw();

    lbTick++;
    if (lbTick % 10 === 0) {
      renderLeaderboard();
    }
    animId = requestAnimationFrame(loop);
  }

  // Listeners de UI
  spinSlider.addEventListener("input", () => {
    spinVal.textContent = Number(spinSlider.value).toFixed(2);
  });

  slopeSlider.addEventListener("input", () => {
    slopeVal.textContent = `${slopeSlider.value}°`;
  });

  restartBtn.addEventListener("click", startRace);
  modeSelect.addEventListener("change", startRace);
  normalizeToggle.addEventListener("change", startRace);

  pauseBtn.addEventListener("click", () => {
    isPaused = !isPaused;
    pauseBtn.textContent = isPaused ? "Reanudar" : "Pausar";
  });

  followLeaderBtn.addEventListener("click", () => {
    followedName = null;
    cameraLabelEl.textContent = "Cámara: Líder";
    followLeaderBtn.classList.add("hidden");
    renderLeaderboard();
  });

  // Carga inicial
  fetch("provincias.json")
    .then((res) => res.json())
    .then((data) => {
      rawProvinces = data;
      startRace();
      loop();
    })
    .catch((err) => {
      console.error("Error cargando provincias.json:", err);
      raceStatusEl.textContent = "Error al cargar JSON";
    });
})();