// Scintille che fluttuano sullo sfondo + esplosione di cuori.
// Le scintille sono immagini già pronte e girano a 30 fotogrammi al secondo: poca batteria, stesso effetto.
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const FRAME = 1000 / 30;
let ctx, W, H, motes = [], pops = [], raf = 0, last = 0, sprites = null;

function resize() {
  const c = ctx.canvas, dpr = Math.min(1.5, devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  c.width = W * dpr; c.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function sprite(hue) {
  const c = document.createElement('canvas'), s = c.width = c.height = 48, x = c.getContext('2d');
  const g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, `hsla(${hue}, 90%, 80%, 1)`); g.addColorStop(0.16, `hsla(${hue}, 90%, 75%, .9)`);
  g.addColorStop(0.3, `hsla(${hue}, 90%, 70%, .28)`); g.addColorStop(1, `hsla(${hue}, 90%, 70%, 0)`);
  x.fillStyle = g; x.fillRect(0, 0, s, s);
  return c;
}

const mote = () => ({
  x: Math.random() * W, y: H + Math.random() * H * 0.5,
  r: 0.6 + Math.random() * 1.8, vy: 0.12 + Math.random() * 0.35,
  sway: Math.random() * Math.PI * 2, warm: Math.random() < 0.3,
  life: 0.25 + Math.random() * 0.55,
});

function heartPath(x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.3);
  ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.8, x, y + s);
  ctx.bezierCurveTo(x, y + s * 0.8, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3);
  ctx.fill();
}

function frame(t) {
  raf = requestAnimationFrame(frame);
  const dt = t - last;
  if (!pops.length && dt < FRAME - 2) return;   // i cuori girano alla massima fluidità, le scintille no
  last = t;
  const k = Math.min(4, dt / 16.7);             // stessa velocità su schermi a 60 e a 120 Hz
  ctx.clearRect(0, 0, W, H);
  for (const m of motes) {
    m.y -= m.vy * k; m.sway += 0.01 * k;
    if (m.y < -10) Object.assign(m, mote(), { y: H + 10 });
    ctx.globalAlpha = Math.max(0, m.life * Math.min(1, (H - m.y) / 200) * Math.min(1, m.y / 200));
    const d = m.r * 12;
    ctx.drawImage(sprites[m.warm ? 1 : 0], m.x + Math.sin(m.sway) * 12 - d / 2, m.y - d / 2, d, d);
  }
  ctx.globalAlpha = 1;
  pops = pops.filter(p => p.a > 0.02);
  for (const p of pops) {
    p.x += p.vx * k; p.y += p.vy * k; p.vy += 0.08 * k; p.vx *= 0.985 ** k; p.a *= 0.972 ** k; p.rot += p.vr * k;
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    ctx.fillStyle = `hsla(${p.hue}, 90%, 68%, ${p.a})`;
    heartPath(0, -p.s / 2, p.s);
    ctx.restore();
  }
}

export function startSparks() {
  const c = document.getElementById('sparks');
  if (reduce || ctx || !c) return;
  ctx = c.getContext('2d');
  resize();
  sprites = [sprite(340), sprite(38)];
  // sui telefoni la barra del browser che appare e scompare cambia solo l'altezza: non serve rifare la tela
  addEventListener('resize', () => { if (innerWidth !== W || innerHeight > H) resize(); });
  motes = Array.from({ length: Math.round(Math.min(46, (W * H) / 16000)) }, () => Object.assign(mote(), { y: Math.random() * H }));
  raf = requestAnimationFrame(frame);
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(raf);
    if (!document.hidden) raf = requestAnimationFrame(frame);
  });
}

export function burst(x, y, n = 28) {
  if (reduce || !ctx) return;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 5;
    pops.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3, s: 8 + Math.random() * 12, a: 1,
      rot: Math.random() - 0.5, vr: (Math.random() - 0.5) * 0.1, hue: Math.random() < 0.75 ? 345 : 35 });
  }
  try { navigator.vibrate?.([10, 40, 10]); } catch { /* non su iPhone */ }
}
