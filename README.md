# LineScan Workbench · 线扫工作台

在浏览器里查看线扫图像、激光轮廓与三维点云，检查采集质量，从点云提取区域尺寸，再回到原图核对。一个 HTML 文件，读取、计算和导出都在本机完成。

**[下载离线查看器 v0.3.0 · 4.9 MB](https://github.com/Sesame7/linescan-workbench/releases/download/v0.3.0/LineScan-Workbench.html)**　[使用说明与格式](docs/viewer.md)　[车体原图 · 2.13 GB](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-v1)

用桌面版 Edge 或 Chrome 打开下载的文件。点 **打开数据** 右侧的箭头，选择 **倾斜样件**，直接查看自动分区和尺寸。点 **查看示例** 可试用真实转向架扫描。自己的文件、文件夹和 ZIP 可直接拖入窗口。

![倾斜样件校正后分成四个区域，选中的凸台长 36 mm、宽 18 mm、高 6 mm](docs/processing.jpg)

## 可以做什么

- **浏览采集**　按帧号组织序列，配对图像、R 和 X，保留缺帧位置。放大检查原始像素，沿底部全景条定位，查看帧、行、列与原始读数。
- **检查采集质量**　按 `Q` 检查整组数据。可以在全景条和列表中定位缺帧、重复帧行、曝光异常、纹理变化、低有效率与轮廓跳变。逐帧趋势可以点选回查。
- **测量**　按 `M` 测距、测角、计算面积，拟合直线、圆或平面。沿剖面测台阶、沟槽宽度和峰谷间距。可按已知长度、设备参数或编码器行距标定。
- **看三维**　从当前视野的高度和坐标生成点云，按高度或原图着色。双击一个生成的点，返回对应的图像位置。已有的点云也可直接打开。
- **处理点云**　按 `T` 去除孤立点、拟合基准面、分割正负高度区域。自动量取长宽、高差和近圆轮廓的直径。没有基准面的独立物体可用空间聚类。
- **复核数据**　逐行检查剖面，框选区域看统计量，定位低有效率的连续扫描行。对重复结构可检测亮度周期和弱边缘候选。
- **带走结果**　保存带图例、标记和曲线的 PNG，导出检查、测量、剖面或选区 CSV，保存当前显示点集为二进制 PLY。

## 验证自动尺寸

内置的 **倾斜样件** 是一份可重复生成的合成 PLY，带有微小的表面起伏。默认处理从 73,121 个点中剔除 240 个孤立点，拟合出约 7° 的倾角。表中尺寸均为毫米。

| 区域 | 设计轮廓 | 相对基准面高度 |
| --- | --- | --- |
| 01 斜放凸台 | 36 × 18 | +6 |
| 02 圆台 | 直径 20 | +10 |
| 03 圆端槽 | 32 × 10 | −3 |
| 04 凸台 | 24 × 14 | +4 |

在画面或列表中选中区域，点 **单独显示** 查看局部。按 `M` 可以直接在校正后的点云上复测，按 Esc 返回。点 **剔除 240 点** 可检查被滤掉的点。切换阶段不会改写输入文件。

[去噪对照](docs/outliers.jpg) · [圆台直径](docs/cylinder.jpg) · [自动阈值、手选基准与结果含义](docs/viewer.md#点云处理)

## 用模拟样件验证测量

点 **打开数据** 右侧的箭头，选择 **模拟样件**。这是一组带已知尺寸的合成数据，行、列及高度每个单位都对应 0.1 mm。无需另下文件。

1. 按 `F` 使全图居中。按 `M`，在测量类型里选择 **沟槽 / 峰宽**。在第 13 帧第 0 行的剖面曲线上，依次点槽口两侧的平台，例如列 128、283。半高宽应为 **8 mm**，槽底相对基线 **−3 mm**。
2. 改选 **台阶高度**，在曲线上依次点列 55、74 和 130、148，第二段平台比第一段高 **4 mm**。
3. 按 `Q`。样件预置了缺失高度帧、相邻重复行、暗带、亮带、局部模糊、重复帧和高度异常。默认检查能定位到 9 个待复核区间。

![模拟样件上选出槽口两侧的平台，测得 8 mm 半高宽和 3 mm 槽深](docs/checkpiece.jpg)

[检查与标定方法](docs/viewer.md#采集检查) · [检查面板](docs/inspection.jpg) · [在车侧灰度和高度图上拟合圆](docs/measurement.jpg)

## 支持的数据

| 输入 | 支持的常见格式 |
| --- | --- |
| 图像、高度图 | BMP、PNG、JPEG、WebP、TIFF、PGM、PFM、NPY、NPZ |
| 无文件头采集 | RAW、BIN、R16、F32，可设行宽、数值类型、字节序、文件头和行步长 |
| 数值表与轮廓 | CSV、TSV、TXT、ASC，含 XZ 截面、XYZ 坐标、矩阵和 Profile CSV |
| 点云 | PLY、PCD、未压缩 LAS、XYZ、XYZRGB、PTS、OBJ 顶点 |
| 压缩包 | 常规 ZIP，可直接多选本项目发布的分包 |

[详细支持范围、采样上限及坐标定义](docs/viewer.md) · [双通道视图](docs/workbench.jpg) · [点云示例](docs/point-cloud.jpg) · [原图着色](docs/texture.jpg)

## 用车侧数据试一次

[2024-03-01 车侧扫描](datasets/20240301/README.md) 包含 OUT、IN 两次反向采集。可同时选中发布页里的 26 个 ZIP，或打开恢复后的 `data/20240301/` 文件夹。

1. 在 **OUT** 中打开 **双通道**，移动光标查看灰度与 R/X 的帧行对应。按 `J` 定位灰度第 132 帧第 949 行，对应 R/X 第 133 帧第 794 行。
2. 切换 **两次过车** 查看同一局部的配准结果。配准位置是估计值，两次采集的车辆身份未经独立核实。
3. 回到 **双通道**，点 **选区 → 右格栅 → 列 1420**。这条采样带有 30 个主亮度峰、1 个边缘弱峰，周期为 119 行。
4. 点 **检查**。默认阈值下，OUT 的 4 段低有效率集中在对应高度帧 133 的末端。IN 有 1 段低有效率和 2 段细节变弱。检查结果可点选复核，不能仅凭这些信号断定采集故障。
5. 关闭检查，按 `F` 查看全段，再按 `T` 处理点云。在分区列表中选择区域，点定位图标回到原图，查看该区的采样位置和极值点。要看更细的结构，可在图像中按 `R` 框选，再点 **选区点云**。

![车侧右格栅的原图、选区和亮度峰](docs/grille.jpg)

本批次缺少沿车身方向的距离标定。点云只表达相对几何关系，不能据此读取毫米尺寸。弱峰和低有效率都用于定位复核，不能单独证明零件缺陷。

## 恢复原始图像

Git 仓库保存源码、小型示例和校验清单。26 个 ZIP 存放在 GitHub Releases，无需 Git LFS。恢复原图需 Python 3.11 或更新版本，建议预留 10 GB 可用空间。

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

## 开发与验证

构建查看器用 Node.js 22.18 或更新的兼容版本。仓库已带压缩示例和配准参数，构建时无需下载车侧原图或安装 Python。

```sh
npm ci
npm run build
npm run verify
```

构建生成 `dist/LineScan-Workbench.html` 和 `dist/SHA256SUMS.txt`。`verify` 包含类型检查、自动测试、构建和断网浏览器验收。浏览器测试调用本机的 Edge、Chrome 或 Chromium，可用环境变量 `LINESCAN_BROWSER` 指定可执行文件路径。设置 `LINESCAN_WEBGL=1` 可使用浏览器的 WebGL 渲染路径。

- `npm run test:sample` 读取完整原图，复核通道偏移、逐行检查结果、点云坐标、分区回查、格栅和两次过车的相关性。已有 ZIP 或铝坯样例时一并检查。
- `npm run test:sample:browser` 从本地打开原图，验证选点回查、分区、取消切换、配准和导出等操作。截图、双向区域表和格栅行范围对照表 `20240301-grille-regions.csv` 保存在 `work/browser/`。
- [示例与配准参数的生成方式](assets/README.md) 记录了输入范围和降采样方法。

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

项目代码和车侧数据尚未指定再分发许可。查看器内附第三方依赖的许可声明。
