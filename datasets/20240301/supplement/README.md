# 2024-03-01 · 两次 LR 车侧采集

**[下载离线索引](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-20240301-Index.html)**　[逐帧统计 CSV](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/frames.csv)　[恢复工具包](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-Restore-20240301.zip)　[补充发布页](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-supplement-v1)　[English](#english)

先下载约 2.8 MB 的 HTML，用近期版本的浏览器打开。上方总览定位区段，点选图中位置或按左右键切换帧。每帧都能看到灰度图文件名中的时间、R/X 点对覆盖率和原始分包链接。预览和雷达图可离线查看，点击下载链接才需要联网。

[![OUT 辅助车辆的灰度和 R 通道缩略图](../../../docs/acquisition.jpg)](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-20240301-Index.html)

## 按用途选取原图

| 复核内容 | 直接下载 | 观察位置 |
| --- | --- | --- |
| 辅助车辆、连接结构与背景分离 | [OUT 9–31](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-out-009-031.zip) · [IN 153–176](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-in-153-176.zip) | 车轮、牵引结构及其前后空隙 |
| 暗场中的稀疏回波 | [OUT 135–139](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-out-135-139.zip) · [IN 10–20](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-in-010-020.zip) | 灰度较暗处仍有局部 R 信号 |
| 端部与跨包配对 | [OUT 128–133](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-v1/lr-out-128-133.zip) · [OUT 133–134](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-out-133-134.zip) | 第 133 帧的 R/X 在前一包，灰度在后一包 |
| 缺测识别 | [IN 249–251](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-in-249-251.zip) | 末帧 251 原始采集仅有灰度，未补造 R/X |
| 格栅、转向架、两次过车对照 | [原车体主段](../README.md) | 原有 26 个分包和分析示例保持不变 |
| 雷达时序 | [全部 4 份记录](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/lr-radar.zip) | 两个采集目录各有 `radar-in.txt` 和 `radar-out.txt` |

用[工作台](../../../README.md)直接打开图像 ZIP。单独查看辅助车辆时，按 **S**，在 **有效值筛选** 中将 **R 范围** 下限设为 `1`，上限留空，排除本批次的负值占位符。可将 **R 相对高度** 色阶设为 `1600–2400` 观察局部。色阶只影响显示。请单独查看雷达文本。

**车体筛选条件不能直接沿用到辅助车辆。** OUT 第 13 帧有 1,487,397 个满足下述条件的点对，套用车体预览范围仅剩 5 个。IN 第 167 帧从 1,304,851 个降到 16 个。预览中几乎空白的区域仍可能含有大量原始回波。

## 恢复和核验

下载[恢复工具包](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-Restore-20240301.zip)，解压到新文件夹，或使用当前仓库。建议预留 24 GB 可用空间。使用 Python 3.11 或更新版本，在解压后的工具包根目录或仓库根目录依次运行。

```sh
python tools/restore.py --complete
python tools/restore.py --complete --verify
```

第一条命令从两次发布取回 42 个 ZIP，逐包、逐文件核对 SHA-256。中断后重跑即可。已有同名文件若内容不同，工具会停止。第二条命令只核对本地结果。完整输出应为 `SHA-256 OK: 1484 files, 17275512053 bytes.`

| 数据范围 | 原文件数 | 原始字节 | 分包 | 下载字节 |
| --- | ---: | ---: | ---: | ---: |
| [原车体主段](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-v1) | 608 | 7,107,922,432 | 26 | 2,127,176,253 |
| [补充采集](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-supplement-v1) | 876 | 10,167,589,621 | 16 | 978,372,904 |
| 合计 | 1,484 | 17,275,512,053 | 42 | 3,105,549,157 |

- 加 `--direction out` 或 `--direction in` 只取一个方向，包括该方向的两份雷达记录。仅核验一侧时也要带上相同参数。
- 已有 ZIP 时，在第一条命令后加 `--archives ./all-zips` 或 `--archives ./body --archives ./extra`。这时只读取指定目录，不联网。
- 自动下载的包缓存在 `work/downloads/` 和其 `supplement/` 子目录。省略 `--complete` 仍按原方式把 608 个车体文件单独放入 `data/20240301/`，两套输出分别占用空间。

完整结果位于 `data/complete/20240301/`，保留采集时的相对目录、文件名及文件字节，包括铭牌、厂名、采集时间和日志原文。复制到本机产生的创建时间、访问时间、空目录和 22 个空文件、完成标记、上传缓存及系统附属项不在恢复范围内。

[原路径与修改时间](timestamps.csv)覆盖两次发布的 1,484 个文件。`modified_utc` 保存原文件最后修改时间，精度与原件一致。它与文件名、雷达日志中的时间含义不同。`--complete` 在新建文件时写回原修改时间，并逐项核对。已有文件的属性不会改动。若内容一致但修改时间不同，可加 `--dest ./new-folder` 在新目录中还原。直接解压早期车体 ZIP 无法还原这些时间。

| 原采集子目录 | 灰度 BMP | R/X 浮点 TIFF 对 | 雷达文件 | 文件总数 |
| --- | ---: | ---: | ---: | ---: |
| `10_50_24_238-out/` | 1–243 | 1–243 | 2 | 731 |
| `10_53_46_222-in/` | 1–251 | 1–250 | 2 | 753 |

单独解压 ZIP 时，两次采集的前缀分别是 `20240301/out/`、`20240301/in/`。工具在完整恢复时自动映射到上表的原目录。各包的内容与哈希可查[车体文件](../files.csv)、[车体压缩包](../archives.csv)、[补充文件](files.csv)、[补充压缩包](archives.csv)。[本次附件校验表](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/SHA256SUMS.txt)还覆盖索引、统计表和工具包。

## 读数与局限

- `frames.csv` 按方向、帧号列出 494 张灰度图。`role` 按灰度帧粗分区段，只用于定位。`gray_archive` 和 `rx_archive` 为各通道所在分包，空白表示未采到。
- 每帧 4096 列 × 950 行。`rx_points` 在原始分辨率统计 R、X 均有限、R > 0、X 不为 −1 或 −1000000 的点对，包含背景。`body_window_points` 在此基础上再要求 `950 ≤ R < 1650` 且 `100 < X < 1350`。这两个数都不代表缺陷数或零件面积。
- 索引横向按原始行和帧号递增，纵向按原始列号递增。每格至多汇总 19 × 19 点。灰度取均值后提亮，轮廓显示有效 R 的均值，色标两端截断到 800 和 2400。两通道未做行偏移校正，IN 未反向。车体主段的对齐参考见[原始说明](../README.md#为什么保留-out-第-133-对-rx)。本批次没有经确认的纵向距离标定。
- 雷达共 1,628 行，OUT 两份各 462、371 行，IN 两份各 418、377 行。原始每行用 `|` 分隔数字时间戳、可读时间和读数。索引按第一列时间绘制第三列，标签取第二列。从文件名及日志看，雷达与图像的时间区间几乎不重合。未核实各设备时钟、事件定义和读数单位，不能按行强行配对或换算里程。
- 在完整恢复后，使用 Node.js 24 或更新版本，在源码仓库根目录执行 `npm ci` 和 `node scripts/acquisition.mjs` 即可重新生成 `dist/20240301/` 中的索引与逐帧表。生成器会核对每个原文件的长度和 SHA-256。

[MIT 许可范围](../../../NOTICE.md)仅覆盖 Sesame7 的自有代码。图像、雷达、轮廓、索引中的实拍资料、清单和其他数据不在授权范围内。

## English

Download the [offline index](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-20240301-Index.html) and choose **English** to browse both passes, individual frame links, R/X coverage and four radar logs. Only downloads require a connection. The original [body sample](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-v1) and this [supplement](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-supplement-v1) contain complementary files.

Extract the [restore kit](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-Restore-20240301.zip) in a new folder with 24 GB free. Use Python 3.11 or later. Run `python tools/restore.py --complete` and then `python tools/restore.py --complete --verify`. The first command fetches 42 archives (3.11 GB). The second verifies all 1,484 files (17.28 GB) offline. The resulting `data/complete/20240301/` preserves original relative paths, names, contents and [modification times](timestamps.csv). File modification times are distinct from the timestamps in the filenames and logs. Creation and access times, upload state and unrelated markers are excluded.

OUT frame 133 spans two ZIP files. IN frame 251 has intensity only. Previews follow acquisition order without channel alignment. R/X counts include background. The radar timestamps have no verified synchronization with the images, and the units are unconfirmed. The MIT grant covers original code by Sesame7 only. The recordings, inventories and derived data are excluded. See [NOTICE.md](../../../NOTICE.md).
