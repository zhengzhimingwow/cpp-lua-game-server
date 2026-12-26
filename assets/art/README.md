# 大乐斗 2D 美术资源库

本目录统一存放**原始高清美术源文件**（透明底 PNG 与动作参考），所有文件按固定前缀和 ID 命名。运行 `python3 tools/art/build_2d_assets.py` 即可自动裁边压缩并导出为游戏运行时使用的轻量化 WebP 资源包（输出到 `client/battle2d/assets/` 与 `manifest.json`）。

## 命名规范

| 目录 | 命名格式 | 说明 |
| --- | --- | --- |
| `characters/` | `char_<物种>_<配色>.png` | 角色基础素体（透明底 PNG，3/4 朝左） |
| `weapons/` | `wpn_<weapon_id>_<英文短名>.png` | 武器贴图，编号与 `sql/cfg_seed.sql` 中 `s_weapon.weapon_id` 一一对应 |
| `backgrounds/` | `bg_<场景名>.png` | 战斗擂台背景图（可选，当前默认由 Canvas 2D 国风武馆矢量绘制） |
| `references/` | `ref_<说明>.<mp4\|gif\|png>` | 动画节奏与视觉参考，不打包进游戏客户端 |

## 当前已收录资源清单

### 角色（`characters/`）
- `char_penguin_red.png` — **红围巾企鹅**（主角色素体；构建脚本自动派生 `char_penguin_red_body.webp`、`char_penguin_blue_body.webp` 对手、`char_penguin_gold_body.webp` 霸主关主三套轻量化躯干）

### 武器（`weapons/`）
- `wpn_1006_kaishan_hammer.png` — **1006 开山金锤**（重型 · 助跑跳砸 `重锤撼地`）
- `wpn_1008_jinyue_sickle.png` — **1008 金月弯镰**（轻巧 · 疾奔连斩 `弯镰连斩`）

### 动画参考（`references/`，仅研发参考，不进线上包）
- `ref_penguin_dual_weapon_demo.mp4` — 双武器攻击完整演示参考
- `ref_penguin_hammer_slam.gif` — 重锤撼地参考动图
- `ref_penguin_sickle_combo.gif` — 弯镰连斩参考动图

## 新增武器出图要求（GPT 生成直接可用）
1. 透明背景 PNG（正方形构图），不要画手、不要画背景或光效。
2. 统一采用粗深棕描边 + 赛璐璐亮面色块 + **红色布条缠柄**，便于脚本自动识别握柄中心。
3. 先确认对称与直线度。优先用竖直正视图，允许调整视角。握柄、杆身、对称护手和刃尖共轴，双剑分别检查并保持平行。月刃等成对结构左右镜像。弯刃、侧把、挂穗按造型保留。
4. 放入 `assets/art/weapons/wpn_<weapon_id>_<slug>.png` 后执行 `python3 tools/art/build_2d_assets.py` 即可自动接入战斗引擎。

## 入库验收

新增或重绘后运行 `python3 tools/art/check_weapon_axes.py`。脚本只读取原图。新增武器需在 AXES 登记直线段或在 VISUAL 标记人工验收。更换视角后重新定位轴线端点，排除挂穗、侧把等干扰。按原图宽度折算到 384 像素，截面中心相对拟合线的均方根偏差超过 0.75 像素时复查重绘。

逐张目检握柄与主体连接处、左右轮廓、成对装饰和透明边缘。直线度合格仍需检查局部弯折和对称性。板砖、折凳、意大利炮、水枪按各自结构目检。接入客户端前另行确认握点和角度。

## SVG 试绘样品

在 macOS 上安装 Pillow 后，进入 `tools/art/vector` 执行 `npm install && npm run build`。对照图使用系统字体 Hiragino Sans GB。脚本从中心线绘制三件武器，输出到 [vector_samples](vector_samples/comparison.png)，不会覆盖原图。SVG 坐标以中心线为 x=0，纵轴范围 0 到 1000。握点见 grips.json，单位为未裁边的 384 像素方图坐标。导出时检查透明轮廓左右镜像差异，色彩高光允许不对称。

[如意金箍棒精绘对比](vector_samples/ruyi_comparison.png) 由 `premium.cjs` 和 `export.py` 生成。原图竖放，对比图横放。精绘版使用独立文件名 `ruyi_premium`，握点为 384 方图中的 (192, 241)。

### [越王勾践剑待审稿](weapons/pending/goujian_sword.png)

1254 × 1254 透明 PNG。参考[湖北省博物馆藏品](https://www.hbww.org.cn/zgzb/p/4694.html)，保留菱纹、蓝色剑格和圆盘剑首，放宽剑身并改用红布缠柄。未裁边握点建议 (627, 1050)，接入时需复核。
