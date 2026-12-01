/* Live speed chart: two smoothed series on a canvas. Classic script -> window.SpeedChart */
(() => {
  const SAMPLES = 90;

  class SpeedChart {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.down = new Array(SAMPLES).fill(0);
      this.up = new Array(SAMPLES).fill(0);
      this.peak = 0;
      this.resize();
      window.addEventListener('resize', () => this.resize());
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const rect = this.canvas.getBoundingClientRect();
      this.w = Math.max(120, rect.width);
      this.h = Math.max(60, rect.height);
      this.canvas.width = Math.round(this.w * dpr);
      this.canvas.height = Math.round(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.draw();
    }

    push(down, up) {
      this.down.push(Number(down) || 0);
      this.up.push(Number(up) || 0);
      this.down.shift();
      this.up.shift();
      const m = Math.max(...this.down, ...this.up);
      this.peak = Math.max(m, this.peak * 0.995);
      this.draw();
    }

    series(values, color, fillTop, scale, w, h) {
      const ctx = this.ctx;
      const n = values.length;
      const step = w / (n - 1 || 1);
      const y = (v) => h - 2 - (v / scale) * (h - 10);

      // Skip the long run of zeros before data starts, otherwise it draws a
      // bright flat line across the bottom of the chart.
      let start = 0;
      while (start < n && values[start] <= 0) start++;
      if (start >= n - 1) return;
      const end = n - 1;

      ctx.beginPath();
      for (let i = start; i <= end; i++) {
        const px = i * step;
        const py = y(values[i]);
        if (i === start) ctx.moveTo(px, py);
        else {
          const prevX = (i - 1) * step;
          const prevY = y(values[i - 1]);
          const cx = (prevX + px) / 2;
          ctx.bezierCurveTo(cx, prevY, cx, py, px, py);
        }
      }
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = color;
      ctx.lineJoin = 'round';
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.stroke();
      ctx.restore();

      // fill
      ctx.beginPath();
      ctx.moveTo(start * step, h);
      for (let i = start; i <= end; i++) ctx.lineTo(i * step, y(values[i]));
      ctx.lineTo(end * step, h);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    draw() {
      const ctx = this.ctx;
      const w = this.w;
      const h = this.h;
      ctx.clearRect(0, 0, w, h);

      const peak = Math.max(...this.down, ...this.up);
      if (peak <= 0) return; // nothing to plot yet

      const scale = Math.max(peak * 1.2, 64 * 1024);

      // grid
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 3; i++) {
        const y = h - (i / 4) * (h - 8) - 2;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.restore();

      this.series(this.up, '#7c5cff', 'rgba(124,92,255,0.28)', scale, w, h);
      this.series(this.down, '#22d3ee', 'rgba(34,211,238,0.30)', scale, w, h);

      // scale label
      ctx.save();
      ctx.fillStyle = 'rgba(231,234,243,0.42)';
      ctx.font = '10px "Segoe UI", system-ui, sans-serif';
      const unit = scale >= 1048576 ? 'MB/s' : 'KB/s';
      const div = unit === 'MB/s' ? 1048576 : 1024;
      ctx.fillText(`${(scale / div).toFixed(0)} ${unit}`, 4, 12);
      ctx.restore();
    }
  }

  window.SpeedChart = SpeedChart;
})();
