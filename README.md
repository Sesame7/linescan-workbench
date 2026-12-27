# LineScan Workbench · 线扫工作台

[English](README.en.md) · [使用手册](docs/viewer.md) · [目标与验证](docs/roadmap.md) · [版本下载](https://github.com/Sesame7/linescan-workbench/releases/tag/v1.0.0)

在浏览器里打开线扫图像、激光轮廓和点云。找到一处异常，可以沿着剖面追到原始帧和测点，也可以把检查条件保存下来，复测下一次采集。

**[下载中文离线版](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Workbench.html)**　[English viewer](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Workbench-en.html)　[接缝示例工程](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/panel.lsw-project.zip)　[全部试用样件](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Examples.zip)

下载 HTML 后用桌面浏览器打开。数据留在本机，无需安装、联网或启动服务。打开文件夹请使用 Chrome 或 Edge。没有采集文件时，点 **查看示例**。若只需要模拟量规，下载[无实拍版](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Synthetic.zip)，内含中英文页面和命令行。

![同一段车侧的灰度图与激光高度图，底部缩略图显示在全长扫描中的位置](docs/workbench.jpg)

## 从一个能核对的结果开始

把 [`panel.lsw-project.zip`](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/panel.lsw-project.zip) 直接拖进工作台，无需解压。点 **核对并恢复**，按 **A**，再点 **运行检测**，即可检查三组模拟板件。打开第二组的间隙结果，点第一个超限区间，检查第 111–145 行的接缝。

| 样件 | 结果 | 复核重点 |
| --- | --- | --- |
| 01-fit | 512 行正常 | 间隙约 3.2 mm，面差约 +0.07 mm |
| 02-shift | 间隙连续超限 82 行，面差 71 行，夹角 45 行 | 第 489 行的孤立偏差单列为短段 |
| 03-review | 73 行无法可靠测量 | 分开查看缺测、双槽、无槽和基面污染 |

[测量原理与交点定义](docs/joint.md) · [其他样件与预期结果](docs/examples.md) · [如何保存工程](docs/project.md)

## 按工作任务查找

| 我想做什么 | 入口与说明 |
| --- | --- |
| 接手一份陌生数据 | [格式与配对](docs/viewer.md) · [RAW 行头与行尾](docs/raw.md) · [多页 TIFF](docs/tiff.md) · [逐点扫描表](docs/tables.md) · [XYZ 坐标图](docs/xyz.md) |
| 调试相机和轮廓仪 | **Q** 采集检查 · **C** [通道与时序](docs/commissioning.md) · [编码器行程](docs/motion.md) · [逐行记录](docs/recording.md) · [平场校正](docs/flat.md) · [光条提取与标定](docs/laser.md) |
| 从图像回到三维测点 | **J** 按行列或点号定位 · **L** [灰度、高度、点云与剖面联动](docs/sections.md) · **T** [去噪、基准面与分区](docs/viewer.md#点云处理) · **G** [表面网格与原值导出](docs/native.md) |
| 量尺寸和定位超限 | **M** [测量与标定](docs/calibration.md) · **B** [连续测量](docs/viewer.md#连续测量与判定) · [直线度和周期](docs/rules.md) · [平面度](docs/flatness.md) · [截面偏差](docs/contour.md) · [焊缝](docs/seam.md) |
| 对比两次采集 | [车侧过车对照](docs/passes.md) · [点云配准](docs/registration.md) · [参考件差异](docs/vision.md) · [多次历史对照](docs/batch.md#多次历史对照) |
| 验证检测方法 | **D** [区域与部件](docs/parts.md) · **N** [标注与复核](docs/notes.md) · [掩膜核对](docs/masks.md) · [纹理模型](docs/model.md) · [模拟异常](docs/simulation.md) |
| 复用检查和移机 | **Ctrl+S** [保存工程或自带数据的工程包](docs/project.md) · **A** [组合方案、离线报告和命令行](docs/batch.md) |

常用输入包括 BMP、PNG、JPEG、TIFF、PGM、PFM、RAW、CSV、NPY、NPZ、PLY、PCD、XYZ、XYZI、PTS、LAS、LAZ、OBJ、STL。具体位深、编码和容量限制见[格式说明](docs/viewer.md)。

## 验证自动尺寸

点打开按钮右侧的箭头，选择 **倾斜样件**。合成点云有 73,121 个点，默认处理剔除 240 个孤立点，拟合出约 7° 的倾角。选中区域可以查看尺寸和原始点，按 **M** 复测。

| 区域 | 设计轮廓（mm） | 高度（mm） |
| --- | --- | --- |
| 斜放凸台 | 36 × 18 | +6 |
| 圆台 | 直径 20 | +10 |
| 圆端槽 | 32 × 10 | −3 |
| 凸台 | 24 × 14 | +4 |

[分区结果](docs/processing.jpg) · [去噪对照](docs/outliers.jpg) · [圆台直径](docs/cylinder.jpg)

## 用模拟样件验证测量

在同一菜单选择 **模拟样件**。这是一组带已知尺寸的合成数据，行、列及高度每个单位都对应 0.1 mm。无需另下文件。

1. 按 `F` 使全图居中。按 `M`，在测量类型里选择 **沟槽 / 峰宽**。在第 13 帧第 0 行的剖面曲线上，依次点槽口两侧的平台，例如列 128、283。半高宽应为 **8 mm**，槽底相对基线 **−3 mm**。
2. 改选 **台阶高度**，在曲线上依次点列 55、74 和 130、148，第二段平台比第一段高 **4 mm**。
3. 按 `Q`。样件预置了缺失高度帧、相邻重复行、暗带、亮带、局部模糊、重复帧和高度异常。默认检查能定位到 9 个待复核区间。

[检查与标定方法](docs/viewer.md#采集检查) · [检查面板](docs/inspection.jpg) · [在车侧灰度和高度图上拟合圆](docs/measurement.jpg)

## 为什么两端会超限

打开 **模拟样件**，按 **B**，点 **开始测量**。沟槽两端有圆角，按直段的宽度要求检查整条槽会偏窄。示例的半高宽限值是 7.9–8.1 mm，连续 3 行同向超限才计入。

![测量沟槽的 567 条原始剖面，两个偏低区间都在圆角处](docs/continuous.jpg)

| 测量范围 | 扫描行 | 结果 |
| --- | --- | --- |
| [含圆角](docs/plans/groove.lsw.json) | 441–1007 | 567 行中有 42 行偏低，集中在 441–461 和 987–1007 |
| [仅直段](docs/plans/straight.lsw.json) | 466–982 | 517 行半高宽均为 8 mm |

点击第二个超限区间，查看器会[定位到第 16 帧第 47 行](docs/continuous-location.jpg)。点 **调整 → 仅直段 → 开始测量** 可复现第二组结果。这个例子说明了检测范围对判定的影响。真实工件的限值应按图纸或实测依据设置。

## 用车侧数据试一次

[2024-03-01 车体主段](datasets/20240301/README.md) 包含 OUT、IN 两次反向采集。下面的复核使用原有的 26 个 ZIP，可同时选中这些分包，或打开恢复后的 `data/20240301/` 文件夹。

想看两次采集的全程，可先下载 [2.8 MB 离线索引](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-20240301-Index.html)，按帧查看灰度、R 轮廓和对应的原图分包。[补充数据](datasets/20240301/supplement/README.md)含辅助车辆、连接段、背景、弱回波和雷达记录。

1. 在 **OUT** 中打开 **双通道**，移动光标查看灰度与 R/X 的帧行对应。按 `J` 定位灰度第 132 帧第 949 行，对应 R/X 第 133 帧第 794 行。
2. 切换 **两次过车** 查看同一局部的配准结果。配准位置是估计值，两次采集的车辆身份未经独立核实。
3. 回到 **双通道**，点 **选区 → 右格栅 → 列 1420**。这条采样带有 30 个主亮度峰、1 个边缘弱峰，周期为 119 行。
4. 点 **检查**。默认阈值下，OUT 的 4 段低有效率集中在对应高度帧 133 的末端。IN 有 1 段低有效率和 2 段细节变弱。检查结果可点选复核，不能仅凭这些信号断定采集故障。
5. 关闭检查，按 `F` 查看全段，再按 `T` 处理点云。在分区列表中选择区域，点定位图标回到原图，查看该区的采样位置和极值点。要看更细的结构，可在图像中按 `R` 框选，再点 **选区点云**。
6. 在 OUT 全段默认分区中选 **04**，点 **原始分辨率复测**。原先的 14,771 个抽样点对应 2,276,450 个主区域点。点定位图标检查[原始极值位置](docs/refined-source-OUT.jpg)，也可以点 **恢复抽样** 返回。

把 [OUT 右格栅方案](docs/plans/out-grille.lsw.json) 载入完整 OUT 采集，可查看 3,630 行、每行 81 列的灰度均值。它保留原始读数，没有预设合格线。上面的周期分析另有取样和平滑步骤。

自动[通道校对](docs/commissioning.md)估计 OUT 为 +795 行，IN 为 +2 行。原有查看设置分别保留 +795 和 0 行，需要时可手动调整。

本批次缺少沿车身方向的距离标定。点云只表达相对几何关系，不能据此读取毫米尺寸。弱峰和低有效率都用于定位复核，不能单独证明零件缺陷。[复测范围与局限](docs/viewer.md#原始分辨率复测)

## 恢复原始图像

Git 仓库保存源码、小型示例和校验清单。原图分包存放在 GitHub Releases，无需 Git LFS。使用 Python 3.11 或更新版本。只恢复车体主段建议预留 10 GB 可用空间。

```sh
git clone https://github.com/Sesame7/linescan-workbench.git
cd linescan-workbench
python tools/restore.py
```

压缩包缓存到 `work/downloads/`。脚本在 `data/20240301/` 下恢复 608 个文件，逐包、逐文件核对 SHA-256。中断后可以重跑。遇到同名且内容不同的本地文件会停止。

| 目的 | 在仓库根目录运行 |
| --- | --- |
| 只下载 OUT | `python tools/restore.py --direction out` |
| 已有完整 ZIP 目录 | `python tools/restore.py --archives work/release` |
| 仅校验已有原图 | `python tools/restore.py --verify` |

要保留两个方向的**完整采集**，可直接解压[恢复工具包](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-Restore-20240301.zip)，或在本仓库运行 `python tools/restore.py --complete`。建议预留 24 GB。42 个 ZIP 合计约 3.11 GB，恢复后在 `data/complete/20240301/` 得到 1,484 个原文件。用 `python tools/restore.py --complete --verify` 离线核验。[恢复范围与分包说明](datasets/20240301/supplement/README.md#恢复和核验)

## 开发与验证

使用 Node.js 24 或更新版本。查看和复测只需 HTML。要在命令行复用方案，可以单独下载[独立 CLI](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-CLI.mjs)，示例命令见[批量检测](docs/batch.md)。

```sh
npm ci
npm run verify
npm run bundle
npm run test:examples
```

- `verify` 运行类型检查、自动测试、程序构建、命令行与离线浏览器测试。`bundle` 另生成无实拍版、模拟样件和示例工程，核对 `dist/SHA256SUMS.txt` 可确认下载内容。
- `npm run build:synthetic` 在 `dist/synthetic/` 构建无实拍版，无需下载或检出车体数据。
- 准备好原图后，`npm run test:sample` 和 `npm run test:sample:browser` 可复查两次采集的完整扫描。浏览器由 `LINESCAN_BROWSER` 指定，设置 `LINESCAN_WEBGL=1` 可测试 WebGL。

[维护与验收](docs/development.md) · [示例和配准参数](assets/README.md) · [中英文兼容性](docs/language.md) · [校验文件](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/SHA256SUMS.txt)

## 独立分析与其他样本

恢复两个方向的车侧原图后，可用 Python 重建早期的[专用预览](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-v1/linescan-20240301.html)和格栅分析表。下列命令已在 Windows、Python 3.14 上验证。

```sh
python -m pip install -r requirements.txt
python tools/preview.py
python tools/analyze.py
python -m unittest discover -s tests
```

`outputs/linescan-20240301.html` 包含车侧拼接图和抽样点云。`outputs/grille.csv` 记录双格栅的逐带结果，可与浏览器算法交叉核对。

可选的 `python tools/billet.py --download` 从 [Zenodo](https://zenodo.org/records/8190119) 获取铝坯样例。打开生成的 `data/external/profiles-csv.zip` 即可查看。该样例由原作者发布，许可见来源页面，仓库和车侧发布包均不包含其数据。

## 许可

项目自有代码采用 [MIT 许可证](LICENSE)，署名 Sesame7。车体原图、实拍衍生资料和第三方材料不在授权范围内，详见[许可范围](NOTICE.md)。离线版的软件许可在未打开数据时从右上角信息菜单查看。
