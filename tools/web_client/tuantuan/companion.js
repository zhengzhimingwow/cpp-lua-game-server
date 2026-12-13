import { Actor, loadModel, readMood } from "./actor.js";

// 首页先显示立绘。模型就绪后接管同一位置，点一下会跳起来打招呼。
export async function greet(button) {
  const canvas = document.createElement("canvas");
  const model = await loadModel();
  button.append(canvas);
  const actor = new Actor(canvas, model, { span: 5.68, center: 2.17, yaw: .31 });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let elapsed = .35;
  let last = 0;
  let greeting = 0;
  let mood = readMood();

  function draw(now) {
    frame = 0;
    const delta = Math.min(.08, (now - last) / 1000);
    last = now;
    elapsed += delta;
    greeting = Math.max(0, greeting - delta);
    if (greeting > 0) {
      const t = 1.6 - greeting;
      // 跳起、稍停，再倒放举手部分回到待机姿势。
      const pose = t < .9 ? t / .9 : t < 1.15 ? 1 : (1.6-t) / .45;
      actor.render("Victory", pose, elapsed, mood);
    } else {
      actor.render("Idle", (elapsed / 2) % 1, elapsed, mood);
    }
    if (greeting || !reduced.matches) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    if (button.offsetWidth && !button.closest("[inert]") && !document.hidden) {
      mood = readMood();
      last = performance.now();
      frame = requestAnimationFrame(draw);
    }
  }

  const size = new ResizeObserver(() => {
    actor.span = Math.max(5.68, 5.3 * canvas.clientHeight / (canvas.clientWidth || 1));
    actor.resize();
    refresh();
  });
  size.observe(canvas);
  const visibility = new MutationObserver(refresh);
  visibility.observe(button.closest("main"), {attributes:true, attributeFilter:["inert"]});
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("storage", refresh);
  reduced.addEventListener("change", refresh);
  button.onclick = () => {
    if (!greeting) greeting = 1.6;
    refresh();
  };
  button.disabled = false;
  last = performance.now();
  draw(last);
  button.querySelector("img").hidden = true;
}
