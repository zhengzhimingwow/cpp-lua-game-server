# 小象团团 · 模型与动作

团团使用 **3D 骨骼动画**。Blender 工程保留蒙皮、骨骼和动作关键帧。H5 加载 [tuantuan.glb](../tools/web_client/tuantuan/tuantuan.glb)，按播放进度计算骨骼姿势，在 WebGL 中实时绘制角色。[明黄与青柠绿领巾](#领巾配色)分别有对应的静态立绘。

## 复现模型

在仓库根目录执行以下命令。已验证的环境为 macOS、Node.js 24.19、npm 11.17、Python 3.11、`bpy` 4.3.0 和 NumPy 1.26.4。Node 依赖由 [package-lock.json](../tools/tuantuan/package-lock.json) 锁定，建模使用 Three.js 0.176.0。命令使用 [uv](https://docs.astral.sh/uv/) 创建独立 Python 环境，生成过程无需打开 Blender 桌面程序。

```sh
mkdir -p build-tuan
uv venv --python 3.11 build-tuan/venv
uv pip install --python build-tuan/venv/bin/python bpy==4.3.0 numpy==1.26.4
npm ci --prefix tools/tuantuan
build-tuan/venv/bin/python tools/tuantuan/amadou_build.py \
  build-tuan/tuantuan.glb --save build-tuan/amadou.blend
```

[amadou_build.py](../tools/tuantuan/amadou_build.py) 以 [amadou_master_ref.jpg](../tools/tuantuan/amadou_master_ref.jpg)（NICI 阿马杜圆润毛绒版）作为官方统一基础素体与皮肤底座，在 Blender 4.3 中直接执行 **Voxel Remesh 一体化有机融合 + 3D 顺毛长绒/摇粒绒雕刻 + 拓扑权重平滑 + 64 射线 BVHTree 半球 AO 烘焙（写入 `COLOR_0.a`）**，输出 59,827 顶点 / 86,702 面、零拼装接缝的一体化主模型，并按模块化皮肤槽拆分：
- **基础素体（`BaseBody`）**：无缝暖灰绒头/奶油大耳/双孔长鼻/胖手脚（`Velour / Face`）+ 蓬松灰棕长毛梨形身躯/手臂/大腿（`Fur`）；
- **头部皮肤槽（`Headwear`）**：毛绒尖顶冬帽 + 冰蓝摇粒绒卷边与大毛球（`Fur / Accessory`）；
- **颈部皮肤槽（`Neckwear`）**：冰蓝毛绒围巾与双层垂尾（`Accessory`）。
后续所有皮肤均直接基于同一套 33 骨骼与素体替换/重染槽位即可兼容全部 15 套战斗动作与 15 件道具。

Blender 工程和 GLB 只包含团团本体及其 15 段骨骼动作。15 件趣味道具由 H5 的 [toys.js](../tools/web_client/tuantuan/toys.js) 和 [goodies.js](../tools/web_client/tuantuan/goodies.js) 用程序创建。[props.js](../tools/web_client/tuantuan/props.js) 合并每件道具的几何体并缓存，[prop_motion.js](../tools/web_client/tuantuan/prop_motion.js) 根据手心或鼻尖的位置驱动道具。在 Blender 里编辑挥动、喷出等动作后，到网页预览中检查手势与道具是否对齐。单独修改道具形状、倾角和播放时长无需重导团团。

首次生成可用 `cmp build-tuan/tuantuan.glb tools/web_client/tuantuan/tuantuan.glb` 与仓库资产比对。单独修改模型无需更新 Three.js。升级前端渲染依赖时再运行 `npm run vendor --prefix tools/tuantuan` 重建本地脚本。

## 在 Blender 编辑和导出

1. 用 Blender 4.3 打开交付的工程或上述生成的 `tuantuan.blend`。建议将手改工程另存到构建目录之外，避免重新生成时覆盖。模型对象为 `TuantuanSkin`，骨架对象为 `Tuantuan`。在大纲视图选中骨架，进入姿态模式。需要透过模型看骨骼时，开启骨架视图显示中的「在前面」。
2. 在「摄影表 → 动作编辑器」（Dope Sheet → Action Editor）切换动作，时间轴从第 0 帧开始。调整姿势后给相关骨骼插入位置和旋转关键帧，保存工程。保留动作名称、骨骼名称、`Paint` 和 `Face` 材质及 `Pigment` 顶点色，以便客户端继续识别。
3. 用下列命令从已保存的工程导出。将输入文件路径替换为手改工程路径。此流程直接读取工程中的网格、权重和动作，无需重新运行 `mesh.mjs`。只从现成工程导出时，准备好上面的 Python 环境即可。

```sh
build-tuan/venv/bin/python tools/tuantuan/rig.py \
  build-tuan/tuantuan.blend build-tuan/edited.glb
# 确认要更新 H5 资产后执行
cp build-tuan/edited.glb tools/web_client/tuantuan/tuantuan.glb
```

**预览差异**　Blender 使用工程内打包的静态脸部贴图、摄影机和灯光。导出脚本在内存中将脸部切回顶点色，保留两个材质分区和蒙皮动作，省去 UV、贴图、灯光及摄影机。通用 GLB 查看器中眼睛和嘴巴会缺失。网页的 [ink.js](../tools/web_client/tuantuan/ink.js) 根据头部绑定姿势坐标绘制五官、腮红与描边。[actor.js](../tools/web_client/tuantuan/actor.js) 按情绪和动作驱动眨眼、扬眉、耳尖回弹、鼻子摆动、发梢和领巾。修改头型或五官位置时，同时检查 `face_texture()` 和前端着色器。

## 骨架与动作时点

模型朝向 +Z，+Y 向上。Blender 使用 `(x, -z, y)`，导出后还原为 Three.js 坐标。共 33 根骨骼。躯干沿 `Root → Pelvis → Chest → Head` 连接，左右手臂和腿各分三段。耳根与耳尖分开，象鼻有 `Trunk.01` 至 `Trunk.06` 六节和末端 `Tip`。角色右侧为负 X，名称以 `.R` 结尾。Three.js 加载后会移除名称中的点，例如前端以 `HandR` 定位右拳，以 `Trunk01` 控制鼻根。

工程按 30 帧/秒编排。前端用归一化进度取样，实际播放速度可由场景调整。出拳、挥动、用鼻子甩出道具等动作在进度 0.5 到达接触或离手姿势，`Slam` 在 0.72 落地。调整片段长度时应保持这些时点对齐。`rig.py` 的 `prop_clips()` 定义四段新增动作，`curl()` 调整六节鼻子的朝向并保持各节原长，`reach()` 从肩膀到手心计算双臂姿势。

| 动作 | 帧范围 | 关键姿势 |
| --- | --- | --- |
| `Idle` | 0–60 | 15、45 帧分别向两侧摆动，首尾相接 |
| `Hop` | 0–12 | 2 帧下蹲，6 帧迈步，10 帧缓冲。场景控制整体位移与跳高 |
| `Punch` | 0–20 | 6 帧蓄力，10–11 帧保持出拳，15 帧收拳 |
| `Jab` | 0–10 | 5 帧出拳，7 帧回收 |
| `Swing` | 0–24 | 7 帧引臂，12 帧挥击，15 帧随动 |
| `Throw` | 0–24 | 7 帧后引，12 帧出手，15 帧随动 |
| `Nose` | 0–26 | 4 帧卷鼻，9 帧抬起，13 帧伸向前方，16 帧下沉后收回。握点为 `Tip` |
| `Puff` | 0–24 | 7 帧吸气下蹲，12 帧抬头从 `Tip` 喷出，15 帧后仰，20 帧回弹 |
| `Fans` | 0–24 | 7 帧双臂展开，12 帧右手前挥，16 帧压低收势。双扇分别跟随 `Hand.R` 和 `Hand.L` |
| `Heave` | 0–32 | 5 帧屈膝，11 帧用右手举起重物，13 帧转肩，16 帧向前落下，19 帧缓冲。握点为 `Hand.R` |
| `Slam` | 0–25 | 10–14 帧收腿，18 帧落地，21 帧回弹 |
| `Hit` | 0–15 | 3–5 帧后仰，10 帧压低重心 |
| `Dodge` | 0–16 | 4–9 帧侧身闪避，13 帧收势 |
| `KO` | 0–20 | 13 帧触地，16 帧回弹，最后保持倒地 |
| `Victory` | 0–26 | 10 帧跃起，16 帧落地，最后保持举手欢呼 |

**资产验证**　2026-12-20 在上述 Blender 4.3 环境中分别从脚本和保存后的 `amadou.blend` 工程导出，两个结果与当前 H5 资产逐字节一致。GLB 大小为 4,200,800 字节，含语义材质分区（`Velour / Face / Fur / Accessory`）、64 射线烘焙顶点 AO（`COLOR_0.a`）、33 根骨骼和 15 段动画，主角使用冰蓝毛绒配饰（`ICE`），对手侧自动切换为薄荷绒绿（`MINT`）。导出使用未压缩 GLB，无需 Draco 解码器。

## 试玩与预览

从仓库根目录启动静态页面，使用本地资源，无需访问外部 CDN。

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory tools/web_client
```

- 打开[团团首页](http://127.0.0.1:8080/)，采用**王者荣耀 / 率土之滨式全屏战斗主界面 + 覆盖式子界面浮窗**（竖屏手机自动旋转为横版画布）：**100% 全屏日落天台即主战斗界面**，待机时展示双 3D 团团原位互动，开战后直接就地播放完整 3D 战斗、受击表情、胜利转鼻与位于底栏上方的紧凑结算条；四周悬浮商业 HUD（左上主角描金头像铭牌与左侧限时活动浮标、右上悬浮体力/金币/状态胶囊、左下圆形功能图标列「背包 / 武库 / 战报 / 试招 / 图鉴」、右下斜切金属主战按钮「异步乐斗 / 闯关踢馆」或游客「友谊试玩 / 开始冒险」）。**点击背包、武库、战报、踢馆、乐斗或试招均以描金半透子浮窗覆盖在战斗画面之上，战斗全程在背景实时推进不中断**，且顶部资源与底部导航栏保持可随时切换或一键收起。试玩与试招使用 [practice.js](../tools/web_client/practice.js) 本地数据，无需启动游戏服，无体力消耗、奖励或历史记录。
- 打开[动作预览](http://127.0.0.1:8080/tuantuan/index.html)选择连播或单个动作。左右拖动旋转，进度条可定格，速度可切换为 1、0.5、0.25 倍。在[趣味道具](http://127.0.0.1:8080/tuantuan/index.html#props)里可按顺序连播 15 件，也可单独选一件并试听命中音效。元气、害羞、慵懒保存在同源浏览器的 `tuantuan.mood` 中，返回首页后生效。浏览器禁止本地存储时，选择只在当前预览页生效。
- 正式闯关需要启用数据库的 GameSvr。本机静态站点使用 8080 端口时默认连接 `ws://127.0.0.1:9001/`。登录、结算和历史回放见[玩法设计](BRAWL_MVP_DESIGN.md)。
- 云端试玩可直接访问 [团团首页](http://47.102.44.119/) 或 [道具预览](http://47.102.44.119/tuantuan/index.html#props)（详见 [ECS 访问说明](ECS.md#访问)）。正式闯关经同一入口的 `/ws` 访问云端游戏服，云端角色与本机开发库独立。

## 立体道具

[道具模型](../tools/web_client/tuantuan/props.js)共用团团的着色和描边。[生活用品](../tools/web_client/tuantuan/toys.js)与[食物和随身物品](../tools/web_client/tuantuan/goodies.js)以握点为原点，沿 +Y 竖直，装饰面朝 +Z。首次使用时合并部件并缓存带顶点色的网格。双扇在两只手上各放置同一模型的一份实例。原 SVG 继续用于图标和无 WebGL 时的展示。

| 关键帧动作 | 默认道具 | 主要挂点 |
| --- | --- | --- |
| `Nose` 卷鼻甩动 | 尖叫鸡、星光激光笔、地铁皮搋子 | `Tip` |
| `Puff` 鼻尖弹出 | 隔夜螺蛳粉、高空冰美式 | `Tip` |
| `Fans` 开合双扇 | 广场舞双扇 | `HandR`、`HandL` |
| `Heave` 负重挥击 | 路边塑料折凳、老板画的大饼、外卖保温箱 | `HandR` |
| `Swing` 挥击 | 卷起来的招聘传单、物业防爆钢叉、城中村平底锅 | `HandR` |
| `Throw` 手抛 | 共享单车车座、过期五仁月饼、甩飞蓝牙耳机盒 | `HandR` |

[道具动作表](../tools/web_client/tuantuan/prop_motion.js)定义每件道具的时长、缩放、摆角和飞行参数。掀桌狂扔临时改用 `Puff` 或 `Throw`。预览保留离手时刻的中心、旋转和大小，拖动到任意位置都能重建飞行姿态。战斗使用独立的[飞行画布](../tools/web_client/tuantuan/flight.js)，可越过角色局部画布边界，关闭时一并释放。[手绘粒子](../tools/web_client/tuantuan/bursts.js)和[合成音效](../tools/web_client/sfx.js)按道具 ID 匹配，只在命中时触发。攻击是否命中由战报决定。

道具随网页代码生成，角色工程只包含团团的骨架、网格和动作。执行以下命令可额外导出一个供 Blender 导入的静态 GLB。15 个网格按道具 ID 和名称标注，保留各自握点和顶点色。网页仍读取程序生成的模型，单独编辑导出文件不会自动回写。

```sh
mkdir -p build-tuan
node tools/tuantuan/export_props.mjs build-tuan/tuantuan-props.glb
```

## 领巾配色

| 配色 | sRGB | 显示位置 | 静态立绘 |
| --- | --- | --- | --- |
| Y05 明黄 | `255, 219, 22` · `#FFDB16` | 首页、大厅主角、动作预览、左侧攻方 | [portrait.png](../tools/web_client/tuantuan/portrait.png) |
| G03 青柠绿 | `178, 213, 69` · `#B2D545` | 关主、挑战列表、右侧守方 | [rival.png](../tools/web_client/tuantuan/rival.png) |

[模型](../tools/tuantuan/mesh.mjs)中只给领巾主体、结和飘带使用 Y05，饰边单独使用奶油色 `#FDF9BB`。守方在[顶点着色器](../tools/web_client/tuantuan/ink.js)中把 Y05 换成 G03，再插值、着色和描边。表中为材质底色，画面会受光照影响。历史战报按原始攻守站位显示，列表中的对方头像与回放中的领巾对应。

换色时同时更新 GLB、着色器和两张立绘。立绘用 450 × 450 透明画布、像素比 1，`Actor` 设置 `span: 5.53`、`center: 2.13`、`yaw: 0.306`，分别以 `rival: false` 和 `rival: true` 调用 `render("Idle", 0.23, 0.35)` 后导出 PNG。右侧由舞台镜像显示。

## 战报播放

[BattleDirector](../tools/web_client/battle_director.js) 依次读取 `BattleReplay.events`。攻守双方共用一次 GLB 下载，各自克隆骨架和播放状态。显示外观与历史快照的形象字段解耦。关主、玩家昵称、等级和技能仍来自各自的数据。

[FighterRig](../tools/web_client/tuantuan/fighter.js) 把冲锋、击退和跳跃位移叠加到片段上。普通攻击在接触姿势同步显示战报、受击动作与生命变化，投掷在手掌或鼻尖的离手位置创建飞行道具，抵达对方后触发反馈。面部着色器 [ink.js](../tools/web_client/tuantuan/ink.js) 与 [actor.js](../tools/web_client/tuantuan/actor.js) 在受击、倒地和反击中实时驱动**痛苦**（`> <` 挤眼痛呼）、**落泪**（眼眶积水、脸颊流泪与飞溅泪滴粒子）、**悲伤**（八字眉、下垂含泪眼与耷耳委屈嘴）、**发怒**（倒八怒目、红颊、额角 `💢` 青筋与怒吼咬牙）及眩晕螺旋眼；**胜利**时团团抬鼻整圈 360° 挥转并吹出金色星星，结算横幅显示期间保持欢呼持续转鼻。同回合的旋风连拳合并往返位移，每拳仍逐条读取服务端结果。跳过时直接使用末条事件的双方生命与战报胜方，重建战斗日志。关闭弹窗会停止两侧动画并释放各自的 WebGL 资源。

完整表情与动作需要 WebGL 2。模型无法加载或浏览器不支持 WebGL 时，首页和战斗使用静态立绘，战报仍能播放和结算。动作预览会提示加载失败。场景和道具由客户端绘制，Blender 工程专注角色本身。

## H5 回归

安装本机 Chrome，执行下列命令。也可通过 `CHROME_PATH` 指定 Chromium 可执行文件。测试在临时回环端口提供静态文件，无需数据库。

```sh
npm ci --prefix tools/tuantuan
npm test --prefix tools/tuantuan
```

2026-12-19，Chrome 回归通过。覆盖 100% 全屏战斗主界面（王者/率土四周悬浮 HUD + 底部圆徽图标列 + 右下角斜切主战大按钮）、战斗进行中弹出覆盖式子界面浮窗（背包、武库、战报、踢馆、试招、登录）并自由切换而不中断战斗、`1280×720` / `660×320` / `320×660`（竖屏自动 90° 旋转）无滚动无遮挡布局、明黄与青柠领巾、四通道受击情绪表情、胜利 360° 转鼻轨迹、损坏模型双立绘降级，以及桌面/移动端多状态实机截图核对。

[浏览器测试](../tests/test_tuantuan.mjs)核对骨骼数量、15 段动作、15 件道具的握点、双扇和鼻尖姿势、投掷离手、单件试招、暂停和进度、性格保存、首页互动、免登录战报、跳过重播后的日志与生命，以及关闭后的画布清理。2026-12-13 在 Chrome 通过。另以测试数据检查挥击、投掷、跳砸、复活和模型请求失败时的立绘降级与结算。用隔离的临时 MySQL 和 GameSvr 验证正式创角、首通、升级三选一和战报回放，详见[开发日志](SERVER_DESIGN.md#小象团团与战报演出)。
