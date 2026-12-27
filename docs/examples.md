# 试用样件 · LineScan Examples

样件只含模拟数据。项目 MIT 许可证仅覆盖自有代码，许可范围见 `NOTICE.md`。

下载 [LineScan-Examples.zip](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Examples.zip)，解压外层一次。用浏览器打开工作台，先拖入 `panel.lsw-project.zip`，保留这个工程包的 ZIP 格式。点 **核对并恢复**，按 **A**，再点 **运行检测** 检查三组接缝，点超限区间可回到原始读数。

Extract the outer archive once. Open the [English viewer](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Workbench-en.html) in a desktop browser and drop `panel.lsw-project.zip` onto it. Choose **Verify and restore**, press **A**, then click **Run** to inspect all three panels. For other cases, open the input from `samples/` and load the matching plan from `plans/`. All data is simulated. The example limits are for checking the software.

## 先核对三个结果

| 组别 | 应看到的结果 |
| --- | --- |
| 01-fit | 512 行正常，间隙约 3.2 mm，面差约 +0.07 mm |
| 02-shift | 间隙连续超限 82 行，面差 71 行，夹角 45 行。第 489 行为短段 |
| 03-review | 73 行无法可靠测量。缺测、双槽、无槽、基面污染分别保留 |

## 按需选择样件

左列是 `samples/` 的输入文件，方案列省略 `plans/` 目录和 `.lsw.json` 后缀。可将数据和一个方案一起拖入，或打开数据后再载入方案。行列从 0 开始，组号从 1 开始。

| 输入 / Input | 方案 / Plan | 可复核的现象 |
| --- | --- | --- |
| `scan-table.csv` | 直接打开 | 按 J 到行 4、列 3，灰度 43，X 0.64，Z 12.4 |
| `strip.lsw.jsonl` | `recording` | 第 380–382 行丢失，180–219 行偏宽 |
| `acquisition.zip` | `commission` | 第一组灰度和高度通道相差 23 行。第二组途中变为 29 行，事件见 `acquisition-truth.json` |
| `variable-feed.zip` | `variable-feed`、`encoder-cloud`、`feed-holes` | 第一组有变速，第三组有停滞。区分轴向重采样与逐点实测行程 |
| `variable-feed.raw` | `raw-feed` | 与变速第一组共用高度和编码器数据，时间戳在行头 |
| `flat-field.zip` | 平场校正工具 | 暗场、亮场、待测件，比较校正前后的条纹 |
| `laser-scenes.zip` | `laser` | 提取激光线，检查反光和缺失回波 |
| `laser-standards.zip` | `laser-standards`、`laser-steps` | 选择第一组，核对光条位置到实测高度的换算和台阶检测 |
| `joint-scenes.zip` | `joint` | 接缝工程对应的原始三组扫描 |
| `weld-scenes.zip` | `weld` | 第二组第 997 行变窄，第三组 704–735 行缺测 |
| `extrusion.zip` | `extrusion` | 参考与异常型材，可导入 `plans/extrusion.csv` 复核截面 |
| `flange_xyz.tiff` | 直接打开 | 逐点 XYZ 坐标图，核对孔洞和网格 |
| `flange-pair.zip` | `flange`、`flatness` | 002 的凹坑命中 318 个像素，003 遮挡需复核 |
| `flange.pcd` | `flatness-pcd` | 与 002 同一表面，980 个有效测点，最小区域宽度约 0.8183 mm |
| `cloud-scenes.zip` | `fixture` | 点云对齐、双向距离和变化复核 |
| `texture-scenes.zip` | 纹理模型训练 | 选择前 8 组训练，将其余组留作独立验证 |
| `strip-simulation.zip` | 包内 `checks.lsw.json` | 对照与注入异常的两份逐行记录，附事件、定位和核对表 |

工作台自带的模拟样件配 `groove`、`straight`。带材样组配 `strip` 和 `projects/strip.lsw-project.json`。`plans/strip.lsw-sim.json` 是异常注入参数。所有方案限值仅用于复现，现场需要独立校准和验证。

## 可选的命令行复核

将 `LineScan-CLI.mjs` 放在解压目录中，用 Node.js 24 或更高版本运行。每次使用新的输出目录。

```powershell
node LineScan-CLI.mjs --project panel.lsw-project.zip --out saved-group
node LineScan-CLI.mjs --plan plans/joint.lsw.json --pictures --out all-panels samples/joint-scenes.zip
node LineScan-CLI.mjs --plan plans/raw-feed.lsw.json --out raw-check samples/variable-feed.raw
```
