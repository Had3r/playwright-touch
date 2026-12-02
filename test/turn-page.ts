// A page that reports what double taps, turning fingers and free-form gestures look like from inside.
export const TURN_PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>turn</title>
<body style="margin:0"><button id="twice" style="display:block;width:200px;height:80px">twice</button>
<div id="dial" style="width:300px;height:300px;background:#ccd;touch-action:none"></div><div style="height:3000px"></div>
<script>
  window.events = []; window.turned = 0; window.gaps = []; window.trail = []; window.most = 0;
  const twice = document.getElementById('twice'), dial = document.getElementById('dial');
  for (const type of ['click', 'dblclick']) twice.addEventListener(type, () => events.push(type));
  const angle = (e) => Math.atan2(e.touches[1].clientY - e.touches[0].clientY, e.touches[1].clientX - e.touches[0].clientX) * 180 / Math.PI;
  let first = null;
  dial.addEventListener('touchstart', (e) => { most = Math.max(most, e.touches.length); if (e.touches.length === 2) first = angle(e); }, { passive: true });
  dial.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (e.touches.length === 1) trail.push([Math.round(e.touches[0].clientX), Math.round(e.touches[0].clientY)]);
    if (e.touches.length !== 2) return;
    let by = angle(e) - first; while (by > 180) by -= 360; while (by < -180) by += 360;
    turned = by;
    gaps.push(Math.hypot(e.touches[1].clientX - e.touches[0].clientX, e.touches[1].clientY - e.touches[0].clientY));
  }, { passive: false });
</script>`;

/** Reads what the page saw, and forgets it. */
export const READ_TURN =
  '(() => { const seen = { events: events.join(), turned: Math.round(turned), gaps: [Math.round(Math.min(...gaps)), Math.round(Math.max(...gaps))], trail: trail.slice(), most }; events.length = 0; turned = 0; gaps = []; trail = []; most = 0; return seen; })()';

export interface Turn {
  events: string;
  turned: number;
  gaps: [number, number];
  trail: [number, number][];
  most: number;
}
