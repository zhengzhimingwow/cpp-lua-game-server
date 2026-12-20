// Run with npm test --prefix tools/tuantuan. No database or running game server required.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { once } from "node:events";

const require = createRequire(new URL("../tools/tuantuan/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const root = new URL("../tools/web_client/", import.meta.url);
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html",
  ".glb": "model/gltf-binary", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const file = new URL("." + (req.url === "/" ? "/index.html" : req.url), root);
  try {
    if (!file.href.startsWith(root.href)) throw new Error("invalid path");
    const data = await readFile(file);
    res.writeHead(200, {"Content-Type": types[extname(file.pathname)]});
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});

// Layout is always landscape. A portrait phone sees the same cabinet rotated
// by 90 degrees, so verify touch targets in physical viewport coordinates.
async function checkLayout(page, controls) {
  const issues = await page.evaluate((controls) => {
    const errors = [];
    const wide = Math.max(innerWidth, innerHeight), short = Math.min(innerWidth, innerHeight);
    const root = document.scrollingElement;
    if (root.scrollWidth > innerWidth + 1 || root.scrollHeight > innerHeight + 1) {
      errors.push(`page scrolls to ${root.scrollWidth}×${root.scrollHeight}`);
    }
    const cabinet = document.querySelector("#cabinet");
    if (Math.abs(cabinet.clientWidth - wide) > 1 || Math.abs(cabinet.clientHeight - short) > 1) {
      errors.push(`#cabinet has logical size ${cabinet.clientWidth}×${cabinet.clientHeight}`);
    }
    const world = document.querySelector("#world-stage");
    const stage = document.querySelector("#battle-stage");
    if (!world || !stage ||
        Math.abs(world.clientWidth - wide) > 1 || Math.abs(world.clientHeight - short) > 1 ||
        Math.abs(stage.clientWidth - wide) > 1 || Math.abs(stage.clientHeight - short) > 1) {
      errors.push(`fullscreen battle stage invalid: world=${world?.clientWidth}×${world?.clientHeight} stage=${stage?.clientWidth}×${stage?.clientHeight}`);
    }
    for (const selector of controls) {
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.left < -1 || r.top < -1 ||
          r.right > innerWidth + 1 || r.bottom > innerHeight + 1) {
        errors.push(`${selector} is clipped or hidden`);
      } else if (!el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))) {
        errors.push(`${selector} is obstructed`);
      }
    }
    return errors;
  }, controls);
  assert.deepEqual(issues, [], `Fullscreen overlay layout at ${JSON.stringify(page.viewportSize())}: ${issues.join(", ")}`);
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  channel: process.env.CHROME_PATH ? undefined : "chrome",
  args: ["--enable-webgl", "--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({viewport:{width:1280, height:720}});
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  page.on("websocket", ws => errors.push("offline demo connected to " + ws.url()));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(url);
  const preview = await page.locator("#link-tuantuan").getAttribute("href");
  await page.goto(new URL(preview, url).href);
  await page.waitForSelector('body[data-ready="true"]');
  const clips = await page.evaluate(async () => {
    const {Actor, loadModel} = await import("./actor.js");
    const model = await loadModel();
    const joints = new Set();
    model.scene.traverse(n => { if (n.isBone) joints.add(n.name); });
    // Observe the actual preview instance without exposing a debug API in the app.
    const sample = Actor.prototype.sample;
    Actor.prototype.sample = function (...args) {
      sample.apply(this, args);
      window.previewActor = this;
    };
    return { count:joints.size, names:model.animations.map(a => a.name).sort() };
  });
  assert.equal(clips.count, 33);
  const moves = ["Dodge","Hit","Hop","Idle","Jab","KO","Punch","Slam","Swing","Throw","Victory"];
  const specials = ["Fans","Heave","Nose","Puff"];
  assert.deepEqual(clips.names, [...moves, ...specials].sort());
  for (const clip of moves) {
    await page.click(`[data-clip="${clip}"]`);
    await page.waitForSelector(`[data-clip="${clip}"][aria-current=true]`);
  }

  await page.click("#show-props");
  assert.equal(await page.locator("[data-prop]").count(), 15);
  for (let id = 1001; id <= 1015; id++) {
    const button = page.locator(`[data-prop="${id}"]`);
    await button.click();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    // Check the real mesh and its anchor before the throw can leave the hand.
    await page.waitForFunction(id => {
      const actor = window.previewActor;
      if (actor?.props.id !== id) return false;
      const anchors = id === 1008 ? ["HandR", "HandL"] :
        [1004, 1005, 1009, 1010, 1013].includes(id) ? ["Tip"] : ["HandR"];
      const items = actor.props.items;
      return items.length === anchors.length && items.every((item, i) => {
        const point = actor.joints[anchors[i]].bone.getWorldPosition(item.position.clone());
        return item.isMesh && item.parent === actor.scene && item.geometry.attributes.position.count > 0
          && point.distanceTo(item.position) < 1e-5;
      });
    }, id, {timeout: 2500});
  }
  await page.click('[data-prop="1008"]');
  await page.locator("#scrub").fill("3500");
  await page.waitForSelector('#start[aria-label="播放"]');
  const yaw = await page.evaluate(() => window.previewActor.yaw);
  await page.click("#angle");
  await page.waitForFunction(before => Math.abs(window.previewActor.yaw - before) > .05, yaw);
  assert.equal(await page.inputValue("#scrub"), "3500");
  assert.equal(await page.evaluate(() => window.previewActor.props.items.length), 2);
  await page.click("#show-moves");
  await page.click('[data-clip="Punch"]');
  await page.locator("#scrub").fill("5000");
  await page.waitForSelector('#start[aria-label="播放"]');
  await page.waitForFunction(() => document.querySelector("#time").textContent === "0.33 / 0.67 s");
  const paused = await page.locator("#time").textContent();
  await page.click("#angle");
  await page.click(".rate");
  await page.click('[data-mood="shy"]');
  assert.equal(await page.locator("#time").textContent(), paused);
  assert.equal(await page.evaluate(() => localStorage.getItem("tuantuan.mood")), "shy");
  assert.equal(await page.evaluate(() => window.previewActor.props.items.length), 0);

  await page.goto(url);
  await page.click(".companion-art:enabled");
  await page.click(".companion-rival:enabled");
  const standbyControls = ["#topbar-guest", "#btn-mute", "#nav-training", "#nav-guide", "#btn-practice", "#btn-adventure"];
  const playback = ["#btn-speed", "#btn-log", "#btn-skip", "#nav-training", "#nav-guide", "#btn-adventure"];
  const result = ["#btn-replay-practice", "#btn-close-battle", "#nav-training", "#nav-guide", "#btn-adventure"];
  await checkLayout(page, standbyControls);
  // Open login sub-window over the live rooftop stage and retain input after closing.
  await page.click("#btn-adventure");
  await page.waitForSelector("#sub-overlay:not(.hidden) #panel-login:not(.hidden)");
  await checkLayout(page, ["#input-account", "#btn-login", "#btn-close-drawer", "#nav-training", "#nav-guide"]);
  await page.fill("#input-account", "keep-me");
  await page.click("#btn-close-drawer");
  await page.waitForSelector("#sub-overlay", {state:"hidden"});
  await page.evaluate(async () => {
    const {Actor} = await import("./tuantuan/actor.js");
    const {PropRig} = await import("./tuantuan/prop_motion.js");
    const seen = window.battleFrames = {
      contacts: [], releases: [], emptyHands: [], scarves: {},
      emotions: { pain: 0, tear: 0, sad: 0, angry: 0 },
      victoryTips: [],
    };
    // Check the lit fleece accessory on an idle frame (Amadou hero ice-blue vs rival mint-green).
    function scarfColor(canvas) {
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.canvas.width = canvas.width;
      ctx.canvas.height = canvas.height;
      ctx.drawImage(canvas, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let ice = 0, mint = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        if (b > 165 && g > 140 && b - r > 22) ice++;
        if (g > 145 && g - r > 18 && g - b > 18) mint++;
      }
      if (ice > 50 && ice > mint) return "ICE";
      if (mint > 50 && mint > ice) return "MINT";
      return "unknown";
    }
    // FighterRig also samples for distance calculations. Only count visible frames.
    const render = Actor.prototype.render;
    Actor.prototype.render = function (clip, u, ...args) {
      render.call(this, clip, u, ...args);
      const canvas = this.gl.domElement;
      const side = canvas.parentElement?.id;
      if (clip === "Idle" && (side === "body-left" || side === "body-right")) {
        seen.scarves[side] ??= scarfColor(canvas);
      }
      if (side === "body-left" || side === "body-right") {
        seen.emotions.pain = Math.max(seen.emotions.pain, this.emotion.x);
        seen.emotions.tear = Math.max(seen.emotions.tear, this.emotion.y);
        seen.emotions.sad = Math.max(seen.emotions.sad, this.emotion.z);
        seen.emotions.angry = Math.max(seen.emotions.angry, this.emotion.w);
        if (clip === "Victory") seen.victoryTips.push(this.point("Tip"));
      }
      if (u === .5 && clip === this.props.move?.clip) {
        seen.contacts.push([clip, this.props.items.length]);
        seen.logBeforeFirstContact ??= document.querySelectorAll(".log-line").length;
      }
      if (u > .5 && (clip === "Puff" || clip === "Throw") && !this.props.items.length) {
        seen.emptyHands.push(clip);
      }
    };
    const release = PropRig.prototype.release;
    PropRig.prototype.release = function () {
      const action = this.actor.current;
      seen.releases.push([action.getClip().name, action.time / action.getClip().duration]);
      return release.call(this);
    };
  });
  await page.click("#btn-practice");
  await page.waitForSelector("#body-right canvas");
  assert.equal(await page.locator(".fighter-rig canvas").count(), 2);
  assert.equal(await page.locator(".log-line").count(), 0);
  await checkLayout(page, playback);
  assert.equal(await page.isVisible("#battle-log"), false);
  // While the battle runs full-screen in the background, pop open sub-windows over it and switch freely!
  await page.click("#nav-guide");
  await page.waitForSelector("#sub-overlay:not(.hidden) #panel-guide:not(.hidden)");
  await checkLayout(page, ["#btn-close-drawer", "#nav-training", "#nav-guide", "#btn-adventure"]);
  await page.click("#nav-training");
  await page.waitForSelector("#panel-training:not(.hidden)");
  await page.click("#btn-adventure");
  await page.waitForSelector("#panel-login:not(.hidden)");
  assert.equal(await page.inputValue("#input-account"), "keep-me");
  await page.click("#btn-close-drawer");
  await page.waitForSelector("#sub-overlay", {state:"hidden"});
  await page.click("#btn-speed");
  await page.click("#btn-log");
  await page.waitForSelector("#battle-log .log-line");
  await page.click("#btn-log");
  await page.waitForSelector("#battle-log", {state:"hidden"});
  await page.waitForSelector("#battle-result:not(.hidden)");
  await checkLayout(page, result);
  const frames = await page.evaluate(() => window.battleFrames);
  assert.deepEqual(frames.scarves, {"body-left":"ICE", "body-right":"MINT"});
  assert.equal(frames.logBeforeFirstContact, 0);
  for (const key of ["pain", "tear", "sad", "angry"]) {
    assert.ok(frames.emotions[key] > 0.7, `expected ${key} emotion > 0.7, got ${frames.emotions[key]}`);
  }
  const vxs = frames.victoryTips.map(p => p.x), vys = frames.victoryTips.map(p => p.y);
  assert.ok(Math.max(...vxs) - Math.min(...vxs) > 0.06 && Math.max(...vys) - Math.min(...vys) > 0.06,
    "expected Victory trunk tip to twirl in a circle");
  for (const clip of specials) {
    assert.ok(frames.contacts.some(([name, count]) => name === clip && count === (clip === "Fans" ? 2 : 1)),
      `missing ${clip} contact`);
  }
  assert.ok(frames.releases.some(([clip]) => clip === "Puff"));
  for (const [clip, time] of frames.releases) {
    assert.equal(time, .5);
    assert.ok(frames.emptyHands.includes(clip));
  }
  const log = await page.locator(".log-line").allTextContents();
  assert.equal(log.length, 9);
  assert.equal(log.filter(l => l.includes("旋风连拳")).length, 3);
  assert.equal(await page.textContent("#hp-txt-left"), "69 / 100");
  assert.equal(await page.textContent("#hp-txt-right"), "0 / 100");
  await page.setViewportSize({width:660, height:320});
  await checkLayout(page, result);
  await page.click("#btn-replay-practice");
  await page.waitForSelector("#body-right canvas");
  await checkLayout(page, playback);
  await page.setViewportSize({width:320, height:660});
  await checkLayout(page, playback);
  await page.click("#btn-skip");
  await page.waitForSelector("#battle-result:not(.hidden)");
  await checkLayout(page, result);
  assert.deepEqual(await page.locator(".log-line").allTextContents(), log);
  assert.equal(await page.locator("#hp-bar-right").evaluate(el => el.style.width), "0%");
  assert.equal(await page.locator("#world-stage").evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.click("#btn-close-battle");
  assert.equal(await page.locator(".fighter-rig canvas, #fx-layer > *").count(), 0);
  await checkLayout(page, standbyControls);
  // Standalone prop audition from overlaid Training sub-window auto-closes overlay and plays full-screen.
  await page.click("#nav-training");
  await page.waitForSelector("#sub-overlay:not(.hidden) #panel-training:not(.hidden)");
  await checkLayout(page, ["#practice-prop", "#btn-drill", "#link-tuantuan", "#btn-close-drawer"]);
  assert.equal(await page.locator("#practice-prop optgroup option").count(), 15);
  await page.selectOption("#practice-prop", "1015");
  await page.click("#btn-drill");
  await page.waitForSelector("#sub-overlay", {state:"hidden"});
  await page.waitForFunction(() => {
    const r = document.querySelector("#fx-layer canvas.proj-fx")?.getBoundingClientRect();
    return r && r.x + r.width/2 > 0 && r.x + r.width/2 < innerWidth &&
      r.y + r.height/2 > 0 && r.y + r.height/2 < innerHeight;
  });
  await page.click("#btn-skip");
  await page.waitForSelector("#battle-result:not(.hidden)");
  assert.equal(await page.locator(".log-line").count(), 1);
  assert.match(await page.textContent("#result-title"), /耳机盒/);
  assert.equal(await page.textContent("#hp-txt-right"), "0 / 25");
  await page.click("#btn-close-battle");
  assert.equal(await page.locator(".fighter-rig canvas, #fx-layer > *").count(), 0);
  // A corrupt GLB must still yield distinct, loadable portraits on the two sides.
  await page.setViewportSize({width:660, height:320});
  await page.route("**/tuantuan.glb", route => route.fulfill({contentType:"model/gltf-binary", body:"invalid"}));
  await page.goto(url);
  await checkLayout(page, standbyControls);
  await page.click("#btn-practice");
  for (const [side, file] of [["left","portrait.png"],["right","rival.png"]]) {
    const portrait = page.locator(`#body-${side} img.tuantuan-img`);
    await portrait.waitFor();
    assert.equal(await portrait.getAttribute("src"), "./tuantuan/" + file);
    await portrait.evaluate(img => img.decode());
  }
  await page.click("#btn-skip");
  await page.waitForSelector("#battle-result:not(.hidden)");
  await page.click("#btn-close-battle");
  assert.deepEqual(errors, []);
  console.log("Tuantuan OK: 33 bones, 15 actions, 15 props, ICE/MINT Amadou accessories, fallback portraits, scrub, mood, greeting, contact, release, 2x practice, landscape, rotation, log, mobile skip, replay, close, no socket.");
} finally {
  await browser.close();
  server.close();
}
