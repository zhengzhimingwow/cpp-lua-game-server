import { Actor, loadModel } from "./actor.js";
import { WEAPONS } from "../game_data.js";
import { weaponSVG } from "../svg_art.js";
import { sfx } from "../sfx.js";
import { moves } from "./prop_motion.js";
import { spin } from "./flight.js";
import { createMeadow } from "./meadow.js";

const $ = selector => document.querySelector(selector);
const scene = $("#scene");
const canvas = $("#actor");
const shadow = $("#shadow");
const scrub = $("#scrub");
const clips = [...document.querySelectorAll("[data-clip]")];
const moods = [...document.querySelectorAll("[data-mood]")];
const defaultAngle = .56;
const moodKey = "tuantuan.mood";
const arc = u => 4 * u * (1 - u);

// 战斗的冲锋位移由场地控制。单人预览中沿角色朝向移动，保留起跳、命中的时间点。
function move(actor, name, u) {
  let forward = 0;
  let lift = 0;
  if (name === "Hop") {
    lift = .54 * arc(u);
  } else if (name === "Slam") {
    const air = Math.max(0, Math.min(1, (u - .16) / .56));
    lift = 1.28 * arc(air);
  } else if (name === "Dodge") {
    forward = -.44 * arc(u);
    lift = .12 * arc(u);
  } else if (name === "Hit") {
    const slide = u < .31 ? u / .31 : (1 - u) / .69;
    forward = -.36 * slide * slide * (3 - 2 * slide);
    lift = .14 * arc(Math.min(1, u / .54));
  }
  actor.body.position.set(forward * Math.sin(actor.yaw), lift, forward * Math.cos(actor.yaw));
  return lift;
}

function selectMood(value) {
  const selected = moods.find(button => button.dataset.mood === value) || moods[0];
  for (const button of moods) button.setAttribute("aria-pressed", button === selected);
  return selected.dataset.mood;
}

// 单人预览时没有对手。投掷后的短弧线仍由离手姿态计算，任意拖动都能还原。
function propPose(actor, clip, u, time, mood) {
  const spec = moves[clip.id];
  const mesh = actor.props.items[0];
  mesh.visible = true;
  const beat = Math.max(-1, Math.min(1,(u-.5)*2.5));
  const pose = .5 + .5*beat;
  if (!spec.flight || pose <= .5) {
    actor.render(clip.name,pose,time,mood);
    return;
  }
  const t = Math.min(1,beat*1.2);
  actor.sample(clip.name,.5,time-(u-.5)*clip.duration,mood);
  const release = actor.props.release();
  actor.sample(clip.name,pose,time,mood);
  spin(mesh,release,spec.turns,t);
  mesh.position.add(release.center);
  mesh.position.x += 2.3*t*Math.cos(actor.yaw-.78);
  mesh.position.z -= 2.3*t*Math.sin(actor.yaw-.78);
  mesh.position.y += .79*arc(t)-.78*t;
  mesh.scale.multiplyScalar(Math.min(1,(1-t)*5));
  mesh.visible = t < 1;
  actor.paint();
}

function propChoices() {
  const order = [1005,1008,1010,1007,1014,1004,1006,1013,1001,1002,1003,1009,1011,1012,1015];
  return order.map(id => {
    const spec = moves[id];
    const button = document.createElement("button");
    button.dataset.prop = id;
    button.title = WEAPONS[id].name;
    button.innerHTML = weaponSVG(id);
    button.append(spec.label);
    $("#prop-list").append(button);
    // 留出拿稳和收势的时间，连播时便于分辨短动作。
    return {button, id, name:spec.clip, duration:spec.ms/1000*1.25+.78};
  });
}

function startPreview(model) {
  const actor = new Actor(canvas, model, { span: 6.55, center: 2.32, yaw: defaultAngle });
  const durations = new Map(model.animations.map(clip => [clip.name, clip.duration]));
  const playlist = clips.slice(1).map(button => ({
    button, name: button.dataset.clip, duration: durations.get(button.dataset.clip),
  }));
  const catalog = propChoices();
  const propButtons = [$("#all-props"), ...catalog.map(c => c.button)];
  let withProps = false;
  const rates = [1, .5, .25];
  let speed = 0;
  let playing = true;
  let selection, sequence, duration, current, mood;
  let time = 0;
  let motionTime = 0;
  let target = defaultAngle;
  let drag;
  let side;
  let lastFrame = 0;
  let frame = 0;

  function redraw() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  function layout() {
    const top = $("header").getBoundingClientRect().bottom;
    const bottom = $(".panel").getBoundingClientRect().top;
    const room = bottom - top;
    const aspect = withProps ? 1.62 : 1;
    side = Math.max(1,Math.round(Math.min(scene.clientWidth / (withProps ? 1.29 : 1), room)));
    const canvasTop = top + (room - side) * .68;
    const feet = canvasTop + side*.854;
    const meadow = createMeadow(scene.clientWidth / scene.clientHeight,feet/scene.clientHeight);
    meadow.id = "meadow";
    meadow.setAttribute("aria-hidden", "true");
    $("#meadow")?.remove();
    scene.prepend(meadow);
    canvas.style.width = Math.round(side*aspect) + "px";
    canvas.style.height = side + "px";
    canvas.style.top = canvasTop + "px";
    shadow.style.width = side * .51 + "px";
    shadow.style.height = side * .074 + "px";
    shadow.style.top = feet + "px";
    actor.resize();
    redraw();
  }

  function tick(now) {
    frame = 0;
    const elapsed = lastFrame ? Math.min(.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    if (playing) {
      // 短动作循环时仍让眨眼、耳朵和鼻子的摆动自然延续。
      motionTime += elapsed * rates[speed];
      time = motionTime % duration;
    }
    const diff = target - actor.yaw;
    actor.yaw = Math.abs(diff) < .001 ? target : actor.yaw + diff * (1 - Math.exp(-elapsed * 14));

    // 让时间轴与 glTF 动画的原始片段时长一致，连播时也能定位到任意一帧。
    let localTime = time;
    let clip = sequence[0];
    for (let i = 1; i < sequence.length && localTime >= clip.duration; ++i) {
      localTime -= clip.duration;
      clip = sequence[i];
    }
    if (current !== clip) {
      current?.button.removeAttribute("aria-current");
      current = clip;
      current.button.setAttribute("aria-current", "true");
      actor.props.equip(clip.id || 0);
      if (clip.id) $("#hear").title = "试听" + WEAPONS[clip.id].name;
    }
    const u = Math.min(1, localTime / clip.duration);
    const lift = move(actor, clip.name, u);
    if (clip.id) {
      actor.body.position.x = -.82*Math.cos(actor.yaw-.78);
      propPose(actor,clip,u,motionTime,mood);
    } else {
      actor.render(clip.name, u, motionTime, mood);
    }
    const center = actor.point(clip.name === "KO" ? "Chest" : "Root");
    shadow.style.left = `calc(50% + ${side * (center.x - .5)}px)`;
    shadow.style.transform = `translate(-50%, -50%) scale(${1 - lift * .24})`;
    shadow.style.opacity = 1 - lift * .45;
    scrub.value = Math.round(time / duration * scrub.max);
    scrub.style.setProperty("--val", (time / duration * 100) + "%");
    const label = time.toFixed(2) + " / " + duration.toFixed(2) + " s";
    $("#time").textContent = label;
    scrub.setAttribute("aria-valuetext", clip.button.textContent + " " + label);
    if (!document.body.dataset.ready) {
      document.body.dataset.ready = "true";
      $("#loading").hidden = true;
    }
    if (playing || target !== actor.yaw) redraw();
  }

  function run(value) {
    playing = value;
    lastFrame = 0;
    $("#start").setAttribute("aria-label", playing ? "暂停" : "播放");
    $("#start path").setAttribute("d", playing ? "M4 2h4v16H4zm8 0h4v16h-4z" : "M4 2L18 10L4 18Z");
    redraw();
  }

  function choose(button) {
    selection = button;
    const list = withProps ? catalog : playlist;
    const buttons = withProps ? propButtons : clips;
    for (const item of buttons) item.setAttribute("aria-pressed", item === selection);
    sequence = button === buttons[0] ? list : list.filter(clip => clip.button === button);
    duration = sequence.reduce((sum, clip) => sum + clip.duration, 0);
    motionTime = time = 0;
    run(true);
  }

  function mode(props) {
    withProps = props;
    $("#prop-list").hidden = $("#hear").hidden = !props;
    $("#moves").hidden = props;
    $("#show-moves").setAttribute("aria-pressed",!props);
    $("#show-props").setAttribute("aria-pressed",props);
    document.body.classList.toggle("show-props",props);
    choose(props ? propButtons[0] : clips[0]);
    layout();
  }
  $("#show-moves").onclick = () => mode(false);
  $("#show-props").onclick = () => mode(true);
  $("#hear").onclick = () => { if (current?.id) sfx.playProp(current.id); };
  for (const button of [...clips, ...propButtons]) button.onclick = () => choose(button);
  $("#start").onclick = () => run(!playing);
  $("#again").onclick = () => choose(selection);
  $(".rate").onclick = () => {
    speed = (speed + 1) % rates.length;
    $(".rate").textContent = rates[speed] + "×";
  };
  scrub.onpointerdown = () => run(false);
  scrub.oninput = () => {
    motionTime = time = duration * scrub.valueAsNumber / scrub.max;
    run(false);
  };
  window.addEventListener("keydown", event => {
    if (event.code !== "Space" || event.target.closest("button,input")) return;
    event.preventDefault();
    if (!event.repeat) run(!playing);
  });

  let saved;
  try { saved = localStorage.getItem(moodKey); } catch { /* 隐私模式仍能预览。 */ }
  mood = selectMood(saved);
  for (const button of moods) {
    button.onclick = () => {
      mood = selectMood(button.dataset.mood);
      try { localStorage.setItem(moodKey, mood); } catch { /* 仅本页生效。 */ }
      redraw();
    };
  }

  const views = [[Math.PI / 2, "看侧面"], [0, "看正面"], [defaultAngle, "回原位"]];
  let nextView = 0;
  $("#angle").onclick = () => {
    const delta = views[nextView][0] - actor.yaw;
    target = actor.yaw + Math.atan2(Math.sin(delta), Math.cos(delta));
    nextView = (nextView + 1) % views.length;
    $("#angle b").textContent = views[nextView][1];
    redraw();
  };
  scene.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    scene.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, yaw: actor.yaw };
    target = actor.yaw;
  };
  scene.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    target = actor.yaw = drag.yaw + (event.clientX - drag.x) * Math.PI / canvas.clientWidth;
    nextView = 2;
    $("#angle b").textContent = views[nextView][1];
    redraw();
  };
  scene.onlostpointercapture = () => { drag = null; };

  let resizing;
  window.addEventListener("resize", () => {
    clearTimeout(resizing);
    resizing = setTimeout(layout, 90);
  });
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    clearTimeout(resizing);
    cancelAnimationFrame(frame);
    actor.dispose();
  });
  mode(location.hash === "#props");
}

loadModel().then(startPreview).catch(error => {
  console.error(error);
  document.body.dataset.ready = "false";
  $("#loading").textContent = "团团加载失败，请检查模型文件，或换用支持 WebGL 2 的浏览器。";
});
