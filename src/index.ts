/**
 * cover-drive — run-up (loading) + boundary hit (success) micro-scene.
 * Canvas-based for smooth ball/bat physics.
 */

export interface CoverDriveOptions {
  /** Visual scale multiplier. Default: 1 */
  scale?: number;
  /** Batter kit — shirt, pads, legs, helmet (default `#1f5f3a`) */
  batterColor?: string;
  /** Bowler kit (cap, shirt, etc.). Default: `#1f5f3a` */
  bowlerColor?: string;
  /** Shown on boundary */
  celebrationText?: string;
  /**
   * Status line under the scene.
   * Pass an array: first and last are shown once (idle+start / complete); middle entries
   * repeat in sequence during the loading loop at `textInterval`.
   */
  text?: string | string[];
  /** Interval in ms for cycling middle text entries. Default: 2000 */
  textInterval?: number;
  /** Field container background (canvas base); dark grey in the default look. Default `#12171f` */
  surfaceBackground?: string;
  /** Border around the 300×140 field container. Default `rgba(255,255,255,0.08)` */
  borderColor?: string;
  /** Corner radius of the field container. Number = pixels, or a CSS length (e.g. `1rem`). Default `12` */
  borderRadius?: number | string;
}

export interface CoverDriveController {
  /** Start / resume the "overs" loop — bowler run-up, ball in play. */
  start: () => void;
  /** Fire the hit + boundary + celebration. */
  complete: () => void;
  /** Back to idle. */
  reset: () => void;
  /** Resize the scene; updates canvas backing store so scaling stays sharp. */
  setScale: (scale: number) => void;
  /** Remove from DOM. */
  destroy: () => void;
}

const STYLE_ID = "ef-cover-drive-styles";

function ensureStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.ef-cd {
  --ef-cd-pitch: #1f5f3a;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  min-height: 1px;
}
.ef-cd-surface {
  width: 300px;
  height: 140px;
  position: relative;
  border-radius: var(--ef-cd-surface-radius, 12px);
  overflow: hidden;
  background: var(--ef-cd-surface-bg, #12171f);
  border: 1px solid var(--ef-cd-surface-border, rgba(255,255,255,0.08));
  box-sizing: border-box;
}
.ef-cd-surface canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.ef-cd-ribbon {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 2;
}
.ef-cd-ribbon-inner {
  font-size: 28px;
  font-weight: 900;
  letter-spacing: 0.12em;
  color: #fff3c8;
  text-shadow: 0 2px 24px rgba(240,193,75,0.5), 0 0 60px rgba(240,193,75,0.3);
  opacity: 0;
  transform: scale(0.5);
  transition: none;
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
}
.ef-cd-ribbon-inner.ef-cd-show {
  animation: ef-cd-ribbon-pop 1.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
@keyframes ef-cd-ribbon-pop {
  0% { opacity: 0; transform: scale(0.3) rotate(-5deg); }
  30% { opacity: 1; transform: scale(1.15) rotate(2deg); }
  50% { transform: scale(0.95) rotate(-1deg); }
  70% { transform: scale(1.02) rotate(0deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}
.ef-cd-line {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: rgba(255,255,255,0.5);
  text-align: center;
  min-height: 1.2em;
  max-width: min(280px, 100%);
}
`;
  document.head.appendChild(style);
}

interface BowlerState {
  x: number;
  y: number;
  armAngle: number;
  runPhase: number;
  legPhase: number;
}

interface BatterState {
  x: number;
  y: number;
  batAngle: number;
  swingPhase: number;
}

interface BallState {
  x: number;
  y: number;
  visible: boolean;
  speed: number;
  bounced: boolean;
  trail: { x: number; y: number; a: number }[];
}

const FIELD_W = 300;
const FIELD_H = 140;

const PITCH_LEFT = 30;
const PITCH_RIGHT = 270;
const PITCH_TOP = 45;
const PITCH_BOTTOM = 95;
const PITCH_CENTER_Y = (PITCH_TOP + PITCH_BOTTOM) / 2;

const BOWLER_START_X = PITCH_LEFT + 20;
const BOWLER_DELIVERY_X = PITCH_LEFT + 60;
const BATTER_X = PITCH_RIGHT - 40;
const BATTER_Y = PITCH_CENTER_Y;

const STUMP_HEIGHT = 18;

/** Blend a `#rrggbb` color toward white (0–1) for trim on colored kit. */
function blendWithWhite(hex: string, t: number): string {
  const h = hex.replace("#", "");
  if (h.length !== 6 || t <= 0) return hex;
  const n = (o: string) => Math.round(parseInt(o, 16) + (255 - parseInt(o, 16)) * t);
  return `rgb(${n(h.slice(0, 2))},${n(h.slice(2, 4))},${n(h.slice(4, 6))})`;
}

/** Fixed pitch strip tint (not user-configurable). */
const PITCH_STRIP_COLOR = "#1f5f3a";

function drawPitch(ctx: CanvasRenderingContext2D, groundColor: string): void {
  // Ground (keep in sync with --ef-cd-surface-bg / surfaceBackground)
  ctx.fillStyle = groundColor;
  ctx.fillRect(0, 0, FIELD_W, FIELD_H);

  // Outfield (oval) — centered around the pitch
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(FIELD_W / 2, FIELD_H * 0.78, FIELD_W * 0.48, FIELD_H * 0.55, 0, Math.PI, 0);
  ctx.closePath();
  ctx.fillStyle = "#1a3828";
  ctx.fill();
  ctx.restore();

  // Pitch strip
  ctx.fillStyle = PITCH_STRIP_COLOR;
  ctx.globalAlpha = 0.35;
  ctx.fillRect(PITCH_LEFT + 10, PITCH_CENTER_Y - 8, PITCH_RIGHT - PITCH_LEFT - 20, 16);
  ctx.globalAlpha = 1;

  // Crease lines
  ctx.strokeStyle = "rgba(255,255,255,0.15)";
  ctx.lineWidth = 1;
  // Bowling crease
  ctx.beginPath();
  ctx.moveTo(BOWLER_DELIVERY_X + 10, PITCH_CENTER_Y - 12);
  ctx.lineTo(BOWLER_DELIVERY_X + 10, PITCH_CENTER_Y + 12);
  ctx.stroke();
  // Batting crease
  ctx.beginPath();
  ctx.moveTo(BATTER_X - 8, PITCH_CENTER_Y - 12);
  ctx.lineTo(BATTER_X - 8, PITCH_CENTER_Y + 12);
  ctx.stroke();

  // Stumps at batter end
  drawStumps(ctx, BATTER_X - 6, PITCH_CENTER_Y);
  // Stumps at bowler end
  drawStumps(ctx, BOWLER_DELIVERY_X + 14, PITCH_CENTER_Y);
}

function drawStumps(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.lineWidth = 1;
  for (let i = -2; i <= 2; i += 2) {
    ctx.beginPath();
    ctx.moveTo(x + i, y - STUMP_HEIGHT * 0.4);
    ctx.lineTo(x + i, y + 2);
    ctx.stroke();
  }
  // Bails
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(x - 2.5, y - STUMP_HEIGHT * 0.4);
  ctx.lineTo(x + 2.5, y - STUMP_HEIGHT * 0.4);
  ctx.stroke();
}

function drawBowler(ctx: CanvasRenderingContext2D, s: BowlerState, teamColor: string): void {
  ctx.save();
  ctx.translate(s.x, s.y);

  const legOff = Math.sin(s.legPhase) * 4;

  // Shadow
  ctx.fillStyle = "rgba(0,0,0,0.2)";
  ctx.beginPath();
  ctx.ellipse(0, 12, 6, 2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Legs
  ctx.strokeStyle = teamColor;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-1, 4);
  ctx.lineTo(-2 - legOff, 12);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(1, 4);
  ctx.lineTo(2 + legOff, 12);
  ctx.stroke();

  // Body (torso)
  ctx.fillStyle = teamColor;
  ctx.fillRect(-3.5, -5, 7, 10);

  // Bowling arm
  ctx.save();
  ctx.translate(0, -4);
  ctx.rotate(s.armAngle);
  ctx.strokeStyle = "#e8b89a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -10);
  ctx.stroke();
  // Hand / ball in delivery (leather, white)
  ctx.fillStyle = "#f5f5f5";
  ctx.beginPath();
  ctx.arc(0, -10, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Non-bowling arm
  ctx.strokeStyle = "#e8b89a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-2, -3);
  ctx.lineTo(-5, 2);
  ctx.stroke();

  // Head
  ctx.fillStyle = "#e8b89a";
  ctx.beginPath();
  ctx.arc(0, -8, 3.5, 0, Math.PI * 2);
  ctx.fill();

  // Cap
  ctx.fillStyle = teamColor;
  ctx.beginPath();
  ctx.arc(0, -9.5, 3.5, Math.PI, 0);
  ctx.fill();

  ctx.restore();
}

function drawBatter(ctx: CanvasRenderingContext2D, s: BatterState, teamColor: string): void {
  ctx.save();
  ctx.translate(s.x, s.y);

  // Shadow
  ctx.fillStyle = "rgba(0,0,0,0.2)";
  ctx.beginPath();
  ctx.ellipse(0, 12, 6, 2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Legs (batting stance - slightly apart)
  ctx.strokeStyle = teamColor;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-1, 4);
  ctx.lineTo(-3, 12);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(1, 4);
  ctx.lineTo(3, 12);
  ctx.stroke();

  // Pads
  ctx.fillStyle = teamColor;
  ctx.fillRect(-4, 6, 3, 6);
  ctx.fillRect(1, 6, 3, 6);

  // Body (shirt)
  ctx.fillStyle = teamColor;
  ctx.fillRect(-3.5, -5, 7, 10);
  // Lighter trim / sponsor V
  const trim = blendWithWhite(teamColor, 0.3);
  ctx.fillStyle = trim;
  ctx.beginPath();
  ctx.moveTo(-2, -4);
  ctx.lineTo(0, -1);
  ctx.lineTo(2, -4);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = blendWithWhite(teamColor, 0.5);
  ctx.stroke();

  // Bat
  ctx.save();
  ctx.translate(-3, -2);
  ctx.rotate(s.batAngle);
  // Handle
  ctx.strokeStyle = "#8B7355";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-14, -6);
  ctx.stroke();
  // Blade
  ctx.fillStyle = "#D2B48C";
  ctx.save();
  ctx.translate(-14, -6);
  ctx.rotate(Math.atan2(-6, -14));
  ctx.fillRect(-2, -1.5, 8, 3);
  ctx.restore();
  ctx.restore();

  // Gloves (match kit)
  ctx.fillStyle = teamColor;
  ctx.beginPath();
  ctx.arc(-4, -2, 1.5, 0, Math.PI * 2);
  ctx.fill();

  // Head
  ctx.fillStyle = "#e8b89a";
  ctx.beginPath();
  ctx.arc(0, -8, 3.5, 0, Math.PI * 2);
  ctx.fill();

  // Helmet
  ctx.fillStyle = teamColor;
  ctx.beginPath();
  ctx.arc(0, -9, 4, Math.PI, 0.1);
  ctx.fill();
  // Grille
  ctx.strokeStyle = "#888";
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.moveTo(-3, -6.5);
  ctx.lineTo(-1, -5.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-2, -7);
  ctx.lineTo(0, -5.5);
  ctx.stroke();

  ctx.restore();
}

function drawBall(ctx: CanvasRenderingContext2D, ball: BallState): void {
  if (!ball.visible) return;

  // Trail
  for (const t of ball.trail) {
    ctx.fillStyle = `rgba(255,255,255,${t.a * 0.32})`;
    ctx.beginPath();
    ctx.arc(t.x, t.y, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ball shadow
  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.beginPath();
  ctx.ellipse(ball.x, PITCH_CENTER_Y + 6, 3, 1, 0, 0, Math.PI * 2);
  ctx.fill();

  // Ball (white)
  ctx.fillStyle = "#f5f5f5";
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, 3, 0, Math.PI * 2);
  ctx.fill();

  // Seam
  ctx.strokeStyle = "rgba(120,120,120,0.7)";
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, 2, 0.3, Math.PI + 0.3);
  ctx.stroke();
}

function drawBoundaryRope(ctx: CanvasRenderingContext2D): void {
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.ellipse(FIELD_W / 2, FIELD_H * 0.78, FIELD_W * 0.47, FIELD_H * 0.53, 0, Math.PI, 0);
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * Mount the cover drive "loading" scene. Call `start()` to loop run-up, `complete()` to play boundary.
 */
export function coverDrive(
  container: HTMLElement,
  options: CoverDriveOptions = {}
): CoverDriveController {
  if (typeof document === "undefined") {
    return {
      start: () => {},
      complete: () => {},
      reset: () => {},
      setScale: () => {},
      destroy: () => {},
    };
  }

  ensureStyles();

  const {
    scale = 1,
    batterColor = "#1f5f3a",
    bowlerColor = "#1f5f3a",
    celebrationText = "FOUR!",
    text: textOpt,
    textInterval: textIntervalMs = 2000,
    surfaceBackground = "#12171f",
    borderColor = "rgba(255,255,255,0.08)",
    borderRadius = 12,
  } = options;

  const textArr = Array.isArray(textOpt) ? textOpt : null;
  const middleTexts = textArr && textArr.length > 2 ? textArr.slice(1, -1) : null;
  const idleText: string =
    textArr !== null
      ? textArr[0]
      : typeof textOpt === "string"
        ? textOpt
        : "Ready to bowl.";

  const root = document.createElement("div");
  root.className = "ef-cd";

  const surface = document.createElement("div");
  surface.className = "ef-cd-surface";
  surface.style.setProperty("--ef-cd-surface-bg", surfaceBackground);
  surface.style.setProperty("--ef-cd-surface-border", borderColor);
  surface.style.setProperty(
    "--ef-cd-surface-radius",
    typeof borderRadius === "number" ? `${borderRadius}px` : borderRadius
  );

  const cvs = document.createElement("canvas");
  surface.appendChild(cvs);

  const ribbon = document.createElement("div");
  ribbon.className = "ef-cd-ribbon";
  const ribbonInner = document.createElement("div");
  ribbonInner.className = "ef-cd-ribbon-inner";
  ribbonInner.textContent = celebrationText;
  ribbon.appendChild(ribbonInner);
  surface.appendChild(ribbon);

  const line = document.createElement("div");
  line.className = "ef-cd-line";
  line.textContent = idleText;

  root.append(surface, line);
  container.appendChild(root);

  const ctx = cvs.getContext("2d")!;

  type Mode = "idle" | "loading" | "complete";
  let mode: Mode = "idle";
  let animId = 0;
  let loopStart = 0;
  let completeLineTimer = 0;

  function clearCompleteLineTimer(): void {
    if (completeLineTimer) {
      clearTimeout(completeLineTimer);
      completeLineTimer = 0;
    }
  }

  const bowler: BowlerState = {
    x: BOWLER_START_X,
    y: PITCH_CENTER_Y,
    armAngle: 0,
    runPhase: 0,
    legPhase: 0,
  };

  const batter: BatterState = {
    x: BATTER_X,
    y: BATTER_Y,
    batAngle: -0.5,
    swingPhase: 0,
  };

  const ball: BallState = {
    x: 0,
    y: 0,
    visible: false,
    speed: 0,
    bounced: false,
    trail: [],
  };

  // Completion state
  let completeStart = 0;
  let boundaryBallX = 0;
  let boundaryBallY = 0;
  let hitFlashAlpha = 0;

  let visualScale = Math.max(0.05, scale);

  const DELIVERY_CYCLE = 2800;
  const RUN_UP_DURATION = 0.32;
  const DELIVERY_POINT = 0.36;
  const BALL_REACH_BATTER = 0.54;
  const SOFT_SHOT_END = 0.78;

  const SOFT_PUSH_DIST = 55;
  const SOFT_PUSH_ANGLE = 25 * Math.PI / 180;

  function resetState(): void {
    bowler.x = BOWLER_START_X;
    bowler.y = PITCH_CENTER_Y;
    bowler.armAngle = 0;
    bowler.runPhase = 0;
    bowler.legPhase = 0;
    batter.batAngle = -0.5;
    batter.swingPhase = 0;
    ball.visible = false;
    ball.trail = [];
    hitFlashAlpha = 0;
    boundaryBallX = 0;
    boundaryBallY = 0;
  }

  function drawScene(): void {
    ctx.clearRect(0, 0, FIELD_W, FIELD_H);
    drawPitch(ctx, surfaceBackground);
    drawBoundaryRope(ctx);
    drawBowler(ctx, bowler, bowlerColor);
    drawBatter(ctx, batter, batterColor);
    drawBall(ctx, ball);
  }

  function renderIdle(): void {
    resetState();
    drawScene();
  }

  function loadingLoop(now: number): void {
    if (mode !== "loading") return;

    if (!loopStart) loopStart = now;
    const elapsed = (now - loopStart) % DELIVERY_CYCLE;
    const t = elapsed / DELIVERY_CYCLE;

    // Phase 1: Run-up (0 → RUN_UP_DURATION)
    if (t < DELIVERY_POINT) {
      const runT = Math.min(1, t / RUN_UP_DURATION);
      bowler.x = BOWLER_START_X + (BOWLER_DELIVERY_X - BOWLER_START_X) * easeInOut(runT);
      bowler.legPhase = t * Math.PI * 16;
      bowler.armAngle = Math.sin(t * Math.PI * 8) * 0.4;
      ball.visible = false;
      batter.batAngle = -0.5 + Math.sin(t * Math.PI * 3) * 0.05;
      batter.swingPhase = 0;
    }

    // Phase 2: Delivery moment (DELIVERY_POINT)
    if (t >= DELIVERY_POINT && t < DELIVERY_POINT + 0.03) {
      bowler.armAngle = -Math.PI * 0.75;
      ball.visible = true;
      ball.bounced = false;
      ball.trail = [];
    }

    // Phase 3: Ball traveling to batter (DELIVERY_POINT → BALL_REACH_BATTER)
    if (t >= DELIVERY_POINT && t < BALL_REACH_BATTER) {
      const ballT = (t - DELIVERY_POINT) / (BALL_REACH_BATTER - DELIVERY_POINT);
      const eased = easeInOut(ballT);

      ball.visible = true;
      ball.x = BOWLER_DELIVERY_X + 10 + (BATTER_X - 16 - BOWLER_DELIVERY_X - 10) * eased;

      const bouncePoint = 0.5;
      if (ballT < bouncePoint) {
        ball.y = PITCH_CENTER_Y - 4 + ballT * 8;
      } else {
        const postBounce = (ballT - bouncePoint) / (1 - bouncePoint);
        ball.y = PITCH_CENTER_Y + 2 - postBounce * 6;
        ball.bounced = true;
      }

      ball.trail.push({ x: ball.x, y: ball.y, a: 1 });
      if (ball.trail.length > 8) ball.trail.shift();
      for (const pt of ball.trail) pt.a *= 0.85;

      batter.batAngle = -0.5 + ballT * 0.1;
    }

    // Phase 4: Soft placement shot (BALL_REACH_BATTER → SOFT_SHOT_END)
    if (t >= BALL_REACH_BATTER && t < SOFT_SHOT_END) {
      const shotT = (t - BALL_REACH_BATTER) / (SOFT_SHOT_END - BALL_REACH_BATTER);

      // Gentle bat push — smaller swing than the cover drive
      const swingT = Math.min(1, shotT / 0.3);
      batter.batAngle = -0.4 + easeOut(swingT) * 0.7;

      // Ball nudges softly towards cover area
      ball.visible = true;
      const pushEased = easeOut(Math.min(1, shotT));
      ball.x = BATTER_X - 14 - Math.cos(SOFT_PUSH_ANGLE) * SOFT_PUSH_DIST * pushEased;
      ball.y = BATTER_Y - 2 - Math.sin(SOFT_PUSH_ANGLE) * SOFT_PUSH_DIST * pushEased;

      ball.trail.push({ x: ball.x, y: ball.y, a: 1 });
      if (ball.trail.length > 6) ball.trail.shift();
      for (const pt of ball.trail) pt.a *= 0.8;

      // Fade the ball as the push slows
      if (shotT > 0.7) {
        const fadeT = (shotT - 0.7) / 0.3;
        ball.trail = ball.trail.map(pt => ({ ...pt, a: pt.a * (1 - fadeT) }));
      }

      bowler.x = BOWLER_DELIVERY_X;
      bowler.armAngle = 0;
      bowler.legPhase = 0;
    }

    // Phase 5: Brief pause before next delivery (SOFT_SHOT_END → 1.0)
    if (t >= SOFT_SHOT_END) {
      batter.batAngle = -0.5;
      ball.visible = false;
      ball.trail = [];
      bowler.x = BOWLER_DELIVERY_X;
      bowler.armAngle = 0;
      bowler.legPhase = 0;
    }

    if (middleTexts && middleTexts.length > 0 && loopStart) {
      const wallMs = now - loopStart;
      const idx = Math.floor(wallMs / textIntervalMs) % middleTexts.length;
      line.textContent = middleTexts[idx];
    }

    drawScene();
    animId = requestAnimationFrame(loadingLoop);
  }

  function completeAnimation(now: number): void {
    if (mode !== "complete") return;

    if (!completeStart) completeStart = now;
    const elapsed = now - completeStart;
    const t = Math.min(1, elapsed / 1200);

    ctx.clearRect(0, 0, FIELD_W, FIELD_H);
    drawPitch(ctx, surfaceBackground);
    drawBoundaryRope(ctx);

    // Batter plays a cover drive — front foot forward, blade sweeping through the line
    const swingT = Math.min(1, elapsed / 350);
    batter.batAngle = -0.5 + easeOut(swingT) * 1.6;
    drawBatter(ctx, batter, batterColor);

    // Bowler watches
    bowler.x = BOWLER_DELIVERY_X;
    bowler.armAngle = 0;
    bowler.legPhase = 0;
    drawBowler(ctx, bowler, bowlerColor);

    // Hit flash
    if (elapsed < 200) {
      hitFlashAlpha = 1 - elapsed / 200;
      ctx.fillStyle = `rgba(255,241,168,${hitFlashAlpha * 0.4})`;
      ctx.beginPath();
      ctx.arc(BATTER_X - 12, BATTER_Y - 2, 12 + elapsed * 0.05, 0, Math.PI * 2);
      ctx.fill();
    }

    // Ball racing along the ground — cover drive at ~40° to the off side
    // Batter faces left (towards bowler), so 40° to batter's right = upper-left on canvas
    if (elapsed > 80) {
      const ballElapsed = elapsed - 80;
      const ballT = Math.min(1, ballElapsed / 900);
      const eased = easeOut(ballT);

      const COVER_ANGLE = 30 * Math.PI / 180;
      const COVER_DIST = 160;
      boundaryBallX = BATTER_X - 10 - Math.cos(COVER_ANGLE) * COVER_DIST * eased;
      boundaryBallY = BATTER_Y - Math.sin(COVER_ANGLE) * COVER_DIST * eased;

      // Ball trail
      for (let i = 0; i < 5; i++) {
        const trailT = Math.max(0, ballT - i * 0.04);
        const trailDist = COVER_DIST * easeOut(trailT);
        const tx = BATTER_X - 10 - Math.cos(COVER_ANGLE) * trailDist;
        const ty = BATTER_Y - Math.sin(COVER_ANGLE) * trailDist;
        ctx.fillStyle = `rgba(255,255,255,${0.3 - i * 0.05})`;
        ctx.beginPath();
        ctx.arc(tx, ty, 2 - i * 0.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // The ball (visible while on canvas)
      if (boundaryBallX > -5 && boundaryBallY > -5) {
        // Ground shadow directly under the ball
        ctx.fillStyle = "rgba(0,0,0,0.25)";
        ctx.beginPath();
        ctx.ellipse(boundaryBallX, boundaryBallY + 4, 3.5, 1.2, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#f5f5f5";
        ctx.beginPath();
        ctx.arc(boundaryBallX, boundaryBallY, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Boundary flash when ball crosses rope
      if (ballT > 0.7 && ballT < 0.95) {
        const flashT = (ballT - 0.7) / 0.25;
        ctx.strokeStyle = `rgba(240,193,75,${0.5 - flashT * 0.5})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.ellipse(FIELD_W / 2, FIELD_H * 0.78, FIELD_W * 0.47, FIELD_H * 0.53, 0, Math.PI, 0);
        ctx.stroke();
      }
    }

    // Show FOUR! ribbon
    if (elapsed > 500 && !ribbonInner.classList.contains("ef-cd-show")) {
      ribbonInner.classList.add("ef-cd-show");
    }

    if (t < 1) {
      animId = requestAnimationFrame(completeAnimation);
    }
  }

  function easeInOut(t: number): number {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function easeOut(t: number): number {
    return 1 - (1 - t) * (1 - t);
  }

  function repaintForScale(): void {
    if (mode === "idle") {
      renderIdle();
    } else if (mode === "loading") {
      cancelAnimationFrame(animId);
      drawScene();
      animId = requestAnimationFrame(loadingLoop);
    } else {
      cancelAnimationFrame(animId);
      const now = performance.now();
      const paintAt =
        completeStart > 0 && now - completeStart >= 1200 ? completeStart + 1200 : now;
      completeAnimation(paintAt);
    }
  }

  function applyPixelScale(s: number): void {
    visualScale = Math.max(0.05, s);
    const dpr = window.devicePixelRatio || 1;
    surface.style.width = `${FIELD_W * visualScale}px`;
    surface.style.height = `${FIELD_H * visualScale}px`;
    line.style.maxWidth = `${FIELD_W * visualScale}px`;
    cvs.width = Math.max(1, Math.round(FIELD_W * dpr * visualScale));
    cvs.height = Math.max(1, Math.round(FIELD_H * dpr * visualScale));
    ctx.setTransform(dpr * visualScale, 0, 0, dpr * visualScale, 0, 0);
    repaintForScale();
  }

  function setScale(next: number): void {
    const s = Number.isFinite(next) && next > 0 ? next : 1;
    applyPixelScale(s);
  }

  applyPixelScale(scale);

  function start(): void {
    clearCompleteLineTimer();
    mode = "loading";
    resetState();
    ribbonInner.classList.remove("ef-cd-show");
    line.textContent = textArr ? textArr[0] : "Run-up, push to cover…";
    loopStart = 0;
    cancelAnimationFrame(animId);
    animId = requestAnimationFrame(loadingLoop);
  }

  function complete(): void {
    clearCompleteLineTimer();
    mode = "complete";
    cancelAnimationFrame(animId);
    completeStart = 0;
    if (textArr) {
      line.textContent = textArr[textArr.length - 1];
    } else {
      line.textContent = "That's racing to the boundary…";
      completeLineTimer = window.setTimeout(() => {
        completeLineTimer = 0;
        if (mode === "complete") line.textContent = celebrationText + " — what a shot!";
      }, 600);
    }
    animId = requestAnimationFrame(completeAnimation);
  }

  function reset(): void {
    clearCompleteLineTimer();
    mode = "idle";
    cancelAnimationFrame(animId);
    ribbonInner.classList.remove("ef-cd-show");
    resetState();
    line.textContent = idleText;
    renderIdle();
  }

  function destroy(): void {
    clearCompleteLineTimer();
    mode = "idle";
    cancelAnimationFrame(animId);
    root.remove();
  }

  return { start, complete, reset, setScale, destroy };
}

export default coverDrive;
