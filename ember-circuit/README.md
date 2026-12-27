# 余烬环道 · EMBER CIRCUIT

3A 风格 H5 赛车游戏。原生 WebGL2 + JavaScript 实现，无任何第三方库与外部资源；沿用《余烬前哨》的完整渲染管线（延迟渲染 / PBR / SSR / CSM / SSAO / 大气 / 体积光雾 / 动态 GI），赛车与轮毂为 **Blender 建模**的写实车辆模型（见下文「车辆模型」），并实现赛道、物理与 5 车 AI 竞速。

## 运行

```bash
# 在项目根目录启动任意静态服务器
python3 -m http.server 8080
# 打开
http://localhost:8080/ember-circuit/index.html
```

也支持直接双击 `index.html` 运行。推荐桌面端 Chrome / Edge / Safari / Firefox；手机端支持触屏 + 横屏全屏沉浸式体验。

## 操作

### 键盘 / 鼠标（桌面）
| 按键 | 功能 |
| --- | --- |
| W / ↑ | 油门加速 |
| S / ↓ | 刹车 / 倒车 |
| A / D 或 ← / → | 转向 |
| Space | 手刹漂移 |
| Shift | 氮气加速（消耗氮气槽，漂移会回充） |
| R | 复位到赛道 |
| Esc | 暂停 |

### 手机 / 触屏
- 左下 `◀` `▶`：转向；右下 `油门` / `刹车` / `漂移` / `氮气`：按住生效
- 顶部 `❚❚` 暂停、`复位` 回到赛道
- 点击「开始比赛」时在用户手势内自动请求全屏并调用 `screen.orientation.lock('landscape')` 锁定横屏；不支持方向锁定的浏览器在竖屏时显示「请横屏游玩」遮罩并暂停模拟，旋转后自动恢复
- 触屏设备默认使用「流畅」画质，可在大厅切换；桌面调试可用 `?touch=1` 强制触屏模式

## 玩法

- 5 车同场（玩家 + 4 名 AI），3 圈决胜，赛道全长约 629 m，包含两条 S 弯与长弯、起伏地形
- 车辆物理：自行车转向模型 + 侧向抓地力上限、手刹漂移（降低后轮抓地、提高转向率）、氮气（加速度/极速提升至约 190 km/h）、草沙地减速、车身随地形俯仰侧倾
- AI：沿赛道样条预测前视点 + 弯道曲率限速 + 走线偏移 + 轻度橡皮筋 + 卡死/出界自动复位
- 碰撞：车辆对 OBB/圆柱场景碰撞体（建筑、桥墩、路障、筒仓、油桶、岩石、龙门架立柱）及双圆近似车-车碰撞
- 计时与排名：跨线检测、圈速/最佳圈/极速统计、实时名次、迷你地图、逆行提示；冲线后结算名次与数据
- 音效：WebAudio 实时合成引擎声（随档位/转速变化）、风噪、胎噪、碰撞、倒计时、圈数与冲线提示

## 渲染管线

复用并调整自《余烬前哨》的原生 WebGL2 延迟管线（HDR RGBA16F）：

1. **CSM 级联阴影**：4 级 2048² 深度图，纹素对齐 + 稳定拟合 + 级联混合，静态场景合批后仅少量绘制调用；5 辆赛车（车身/尾翼/车轮等部件）全部动态投射阴影。
2. **延迟 G-Buffer**：Albedo+Metallic / WorldNormal+Roughness / Emissive 三张 MRT，带切线法线贴图。
3. **SSAO 环境光遮蔽**：半分辨率 16 点半球采样、深度感知双边模糊 ×2、深度感知上采样；作用于天空环境漫反射、太阳接触项、点光源与 SSR 高光。
4. **PBR 光照**：GGX + Lambert，环境 BRDF，太阳光 + 最多 16 个动态点光源（赛道龙门灯、车灯、氮气尾焰光等）；车漆为金属度着色（`carPaint0..4`），车玻璃为低粗糙度反射材质。
5. **天空大气**：运行时单次散射 Rayleigh + Mie 天空 LUT + 黄金时刻分级 + 太阳盘/日晕。
6. **SSR 屏幕空间反射**：半分辨率步进 + 二分细化 + 深度/边缘淡出，按粗糙度回退天空 LUT；湿滑赛道、水洼与车漆/车玻璃实时倒映赛车、龙门架与灯带。
7. **体积高度雾 / 体积光**：指数高度霾 + 低空薄雾层 + 噪声扰动；半分辨率步进，每个步进点采样 CSM 阴影形成丁达尔光束，双瓣 HG 前向相位，局部灯具体积散射光晕，3×3 深度感知 Tent 上采样。
8. **动态漫反射 GI（类 Lumen / IFG 思路）**
   - 以相机为中心 4×3×4 = 48 个世界锚定 SH9 探针（间距 6 / 4 / 6 m），相机移动时保留重叠 probe，每帧限量更新（流畅 2 / 均衡 3 / 极致 4，就近优先），旧 probe 轮换刷新；光照阶段 8 探针三线性插值 + SH9 求值，仅作用于漫反射，未就绪时回退天空 LUT。
   - 每个 GI 模型一个 SDF（建筑/龙门/路障/筒仓/岩石/灯板/地形高度图 + 每辆赛车椭球 SDF），相机 GDF 体积（64×32×64 RG16F，随视角移动并按体素对齐）覆盖范围内才加入并分配 Surface Cache tile，离开/销毁移除并释放；车辆移动每帧更新 GDF。
   - Surface Cache：512×512 RGBA16F 图集（12×12 个 32×32 tile），模型进入范围时 GPU 烘焙材质 tile（金属拼缝/锈蚀/漆面/沙地/纯自发光），命中后按 GDF 中的 tile id 直接采样。
   - 每探针 128 条 Fibonacci 球面射线在 GDF 中球面步进，命中后读取 Surface Cache 并结合 CSM 阴影/天空光计算辐射度，再投影为 SH9。
9. **后处理**：HDR 粒子（漂移烟尘、沙尘、氮气蓝焰、碰撞火花、环境余烬）；亮部提取 + 双尺度高斯辉光；ACES 色调映射、电影调色、暗角、颗粒、FXAA；氮气时叠加蓝色屏幕边缘暗角。

## 场景

- 地形：程序化滚沙盆地 + 低矮峡谷天际线（`terrainHeight` 同时供渲染、车辆贴地、相机与 GI 地形高度图使用）
- 赛道：21 个控制点的闭合 Catmull-Rom 样条采样 504 点（≈629 m），按分位生成沥青带、红白路肩、黑白格起终点线、8 处水洼
- 场景：起终点龙门架、中段/后段发光龙门、维修区（发光车库门）、看台、8 根赛道灯杆、12 处弯道混凝土路障、油桶/轮胎堆、集装箱、筒仓、无线电塔、货箱、内外圈岩石与远景巨石/天线；共 97 个静态 GI 模型 + 5 辆动态赛车 GI 模型
- 车辆：3 套 Blender 建模车身（Vanguard LMP / Vesper S / Rampart GT，约 6.7–7.4k 三角面/车）+ 4 套车轮资产（约 1.25–1.54k 三角面/轮）

## 车辆模型（Blender）

5 辆赛车全部使用 Blender 4.5 程序化建模（`tools/blender/*.py`，`bpy`/`bmesh` 脚本），导出为量化二进制网格并内嵌在 `js/car-models.js`（base64，约 1.9 MB），由 `js/car-assets.js` 解码为 GPU VAO（位置 int16 / 法线 int8 / UV int16 / 索引 uint16，切线在加载时计算，UV 为按主法线轴投影的米制坐标）。

| 车型 | 说明 | 对应赛车 |
| --- | --- | --- |
| **Vanguard LMP**（`gt`） | 勒芒原型：低矮宽体 + 窄气泡座舱、车顶进气口、鲨鱼鳍、鹅颈大尾翼、翼子板散热鳃、风刀、大前铲 + 导流板、中置单出排气 | 玩家「余烬」（橙色 + 象牙白双条纹） |
| **Vesper S**（`super`） | 中置引擎超跑：楔形车身、柳叶形 LED 大灯、引擎盖双散热口、侧进气口、引擎盖百叶、低尾翼、双出排气、双条纹 | 青锋（青色）、暮紫（紫色） |
| **Rampart GT**（`muscle`） | 前置引擎肌肉 GT：长车头、双矩形大灯、大嘴格栅、门 + 三角后侧窗（B 柱分隔）、三竖条尾灯 + 侧标志灯、鸭尾 + 高尾翼、四出排气 | 赤焰（红色）、流金（金色 + 黑色条纹） |

**车身结构（`carshell.py`）**：每辆车由「下车身 + 独立座舱」两段式壳体构成，不再是一体化圆润放样。
- 下车身（tub）：64 个纵向站位 × 30 点环形截面的解析放样（PCHIP 型线控制半宽、地板、肩线/腰线高度、车顶拱度、翼子板隆起与侧倾），`nd≈8–9` 的高次侧壁让车侧接近垂直、门槛内收，肩线形成清晰折边；无细分，直接以解析曲面采样成网格（约 2.4–2.6k 三角面）。
- 轮拱：布尔圆柱按「轮胎半径 + 3.2 cm」紧贴切出，外覆薄轮眉唇边；轮距使轮胎外沿与轮眉基本齐平。
- 独立座舱（greenhouse）：另一段放样壳体，底缘埋入下车身 3 cm，与车身自然交出清晰腰线；截面高次顶面形成平车顶 + 圆滑肩部，`tb` 控制侧窗内倾（tumblehome），风挡/车顶/后窗由绝对高度曲线控制。
- **贴合面板**（`patch`）：在壳体同一套三角网格上做双线性参数查询（`point_upper/side_z_lower/top_at_x`），在其上生成 2–5 mm 厚的贴合薄片：前/后风挡与侧窗玻璃 + 黑色窗框胶条、腰线饰条、B 柱、双条纹车漆、大灯灯腔与灯带、引擎盖散热口、侧进气口与导流片、翼子板侧鳃等，全部与车身曲面严格贴合、无穿插。
- 细节件：轮眉唇、前铲 + 端板 + 风刀、侧裙 + 端板、扩散器 + 导流鳍、尾翼（翼型放样 + 端板 + 鹅颈/直立支架）、贯穿式/三竖条尾灯与灯壳、尾唇、排气尾管 + 氮气辉光、后视镜、车顶进气口/鲨鱼鳍、引擎盖百叶等。
- 车轮（4 套共用资产）：闭合环面轮胎（带两条纵向排水槽，无端盖，双侧通透）、对称双面轮辋（外唇 + 内桶 + 中心轮毂）、双侧 Y 型双辐 / 单五辐轮辐、刹车盘、卡钳、中心锁螺母；左右车轮共用同一网格且两面都可见轮辐，前轮随转向、四轮随车速滚动。
- 游戏内材质映射：`paint → carPaint0..4`、`accent → carAccent0..4`、`carbon / glass / chrome / dark / headlight / taillight / nitro → carCarbon …`；车漆为 `carpaint` 程序化清漆金属材质（细闪片 + 轻微橘皮，粗糙度避开 SSR 噪点区），轮胎/碳纤/轮辋/卡钳为干净的非金属或金属材质；全部车辆部件仍走延迟 G-Buffer、CSM 阴影、SSAO、GI 与体积雾。
- 动态 GI：每辆车的椭球 SDF 尺寸取自模型配置（半长 2.27–2.39 m）；氮气尾焰粒子按各车型真实排气口位置发射（原型 1 个、超跑 2 个、肌肉车 4 个）。
- 规模：每车 6.7–7.4k 三角面，每轮 1.25–1.54k 三角面；`js/car-models.js` 约 1.94 MB。

重新生成资产（需要 Blender 4.x）：

```bash
cd ember-circuit/tools/blender
blender -b --factory-startup --python build_all.py     # 重新导出 js/car-models.js
blender -b --factory-startup --python make_previews.py # 可选：Cycles 渲染 previews/*.png
```

预览图（Cycles 渲染）：`tools/blender/previews/`。

| Vanguard LMP | Vesper S | Rampart GT |
| --- | --- | --- |
| ![gt](tools/blender/previews/gt_front34.jpg) | ![super](tools/blender/previews/super_front34.jpg) | ![muscle](tools/blender/previews/muscle_front34.jpg) |
| ![gt rear](tools/blender/previews/gt_rear34.jpg) | ![super rear](tools/blender/previews/super_rear34.jpg) | ![muscle rear](tools/blender/previews/muscle_rear34.jpg) |
| ![gt side](tools/blender/previews/gt_side.jpg) | ![super side](tools/blender/previews/super_side.jpg) | ![muscle side](tools/blender/previews/muscle_side.jpg) |

## 文件结构

```
ember-circuit/
├── index.html            页面 / HUD / 触控层结构
├── style.css             HUD、速度表、迷你地图、菜单、结算与触屏样式
├── README.md
└── js/
    ├── math.js           数学与噪声
    ├── gl-utils.js       WebGL2 封装（Program / 纹理 / FBO）
    ├── geometry.js       程序化几何与网格构建器
    ├── car-models.js     Blender 车辆/车轮模型（自动生成，量化二进制 base64）
    ├── car-assets.js     车辆模型解码器（→ GPU VAO，含切线计算）
    ├── textures.js       10 套程序化 PBR 材质（含 carpaint 车漆）
    ├── shaders-common.js 大气模型、PBR BRDF、CSM 采样
    ├── shaders-deferred.js 天空 LUT、阴影、G-Buffer、SSAO、光照、SSR、体积雾、合成
    ├── shaders-forward.js  粒子、线条、辉光、色调映射、FXAA（武器相关通道未启用）
    ├── shaders-gi.js     GI：GDF 构建、Surface Cache 烘焙、SDF 探针光追、SH9 投影
    ├── scene.js          赛道样条、地形、建筑/道具、GI 模型、碰撞体、灯光
    ├── audio.js          合成引擎/风噪/胎噪/音效
    ├── renderer.js       渲染管线与 GI 资源管理（车辆动态绘制）
    ├── game.js           车辆物理、AI、比赛逻辑、相机、粒子、HUD、触屏
    └── main.js           启动入口
tools/blender/
    ├── carlib.py         基础建模库：旋转体 / 布尔 / 倒角 / 放样 / 导出打包
    ├── carshell.py       解析放样壳体（下车身 / 座舱）+ 参数查询 + 贴合面板（玻璃 / 条纹 / 灯组 / 饰条）
    ├── common_parts.py   车轮、轮眉唇、尾翼（翼型放样）、后视镜、Cycles 预览
    ├── build_gt.py       Vanguard LMP 车型
    ├── build_supercar.py Vesper S 车型
    ├── build_muscle.py   Rampart GT 车型
    ├── build_all.py      生成 js/car-models.js
    ├── make_previews.py  Cycles 预览渲染
    └── previews/         预览图（jpg）
```

## 调试

- `Game.giStrength`（0 关闭 GI 对比）、`Game.ao.strength`、`Game.fog`、`Renderer.gi.stats`（activeModels / probesValid / probesUpdated / gdfBuilds / gdfDirtyEvents）
- `Game.debugStart()`、`Game.debugAdvance(seconds)`、`Game.debugAutoPlayer = true`（AI 代驾用于自动测试完整比赛）
