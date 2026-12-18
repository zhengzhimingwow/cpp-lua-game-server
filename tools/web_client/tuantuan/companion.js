import { Actor, loadModel, readMood } from "./actor.js";

// 先显示立绘。模型就绪后接管同一位置，点一下会跳起来打招呼。
export async function greet(button, { rival = false, yaw = .31, span = 5.68, center = 2.17 } = {}) {
  if (!button) return null;
  const canvas = document.createElement("canvas");
  const model = await loadModel();
  if (!button.isConnected) return null;
  button.append(canvas);
  const actor = new Actor(canvas, model, { rival, span, center, yaw });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let elapsed = rival ? 1.05 : .35;
  let last = 0;
  let greeting = 0;
  let mood = rival ? "lively" : readMood();
  let disposed = false;

  function visible() {
    return !disposed && button.offsetWidth > 0 && !button.closest("[inert]")
      && !button.closest(".hidden") && !document.hidden;
  }

  function draw(now) {
    frame = 0;
    if (disposed) return;
    const delta = Math.min(.08, (now - last) / 1000);
    last = now;
    elapsed += delta;
    greeting = Math.max(0, greeting - delta);
    if (greeting > 0) {
      const t = 1.6 - greeting;
      // 跳起、稍停，再倒放举手部分回到待机姿势。
      const pose = t < .9 ? t / .9 : t < 1.15 ? 1 : (1.6 - t) / .45;
      actor.render("Victory", pose, elapsed, mood);
    } else {
      actor.render("Idle", (elapsed / 2) % 1, elapsed, mood);
    }
    if (greeting || !reduced.matches) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (visible()) {
      mood = rival ? "lively" : readMood();
      last = performance.now();
      frame = requestAnimationFrame(draw);
    }
  }

  const size = new ResizeObserver(() => {
    if (disposed) return;
    actor.span = Math.max(span, (span - .38) * canvas.clientHeight / (canvas.clientWidth || 1));
    actor.resize();
    refresh();
  });
  size.observe(canvas);

  const visibility = new MutationObserver(refresh);
  const mainEl = button.closest("main");
  const sectionEl = button.closest("section");
  if (mainEl) visibility.observe(mainEl, { attributes: true, attributeFilter: ["inert"] });
  if (sectionEl) visibility.observe(sectionEl, { attributes: true, attributeFilter: ["class"] });

  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("storage", refresh);
  reduced.addEventListener("change", refresh);

  const onClick = () => {
    if (!greeting) greeting = 1.6;
    refresh();
  };
  button.addEventListener("click", onClick);
  button.disabled = false;
  last = performance.now();
  draw(last);
  const img = button.querySelector("img");
  if (img) img.hidden = true;

  return {
    refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(frame);
      size.disconnect();
      visibility.disconnect();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("storage", refresh);
      reduced.removeEventListener("change", refresh);
      button.removeEventListener("click", onClick);
      actor.dispose();
      canvas.remove();
      if (img) img.hidden = false;
      button.disabled = true;
    },
  };
}
