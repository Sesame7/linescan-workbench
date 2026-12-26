# LineScan Workbench · 线扫工作台

用浏览器在本地查看线扫灰度图和激光轮廓。当前版本收录两次方向相反的车侧扫描，可以沿车身平移、放大，对照灰度与轮廓，切换两次过车，或旋转局部点云。

**[下载离线预览 · 16 MB](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-v1/linescan-20240301.html)**　[车体原图 · 2.13 GB](https://github.com/Sesame7/linescan-workbench/releases/tag/data-20240301-v1)　[数据说明](datasets/20240301/README.md)

保存 HTML 后用新版 Edge 或 Chrome 打开。图像、点云和交互代码都在文件里，断网也能使用。

![同一位置的车侧灰度图和 R 相对轮廓](docs/preview.jpg)

## 恢复原始图像

Git 仓库保存代码和校验清单。26 个 ZIP 存放在 GitHub Releases，克隆时无需安装 Git LFS。恢复需要 Python 3.11 或更新版本，建议预留 10 GB 空间。

```sh
git clone https://github.com/Sesame7/linescan-workbench.git
cd linescan-workbench
python tools/restore.py
```

脚本缓存压缩包到 `work/downloads/`，在 `data/20240301/` 下恢复 608 个文件，逐包、逐文件核对 SHA-256。中断后可以重跑，内容冲突时会停止并保留本地文件。

| 需要 | 在仓库根目录运行 |
| --- | --- |
| 只下载 OUT | `python tools/restore.py --direction out` |
| 已有完整 ZIP 目录 | `python tools/restore.py --archives work/release` |
| 仅校验本地文件 | `python tools/restore.py --verify` |

## 从原图重建

完整恢复两个方向后，在独立的 Python 环境中运行。已在 Windows、Python 3.14 上验证。

```sh
python -m pip install -r requirements.txt
python tools/preview.py
python tools/analyze.py
python -m unittest discover -s tests
```

- `outputs/linescan-20240301.html` 包含拼接灰度图、配准后的 IN 图、OUT 相对轮廓和抽样点云。缺少走行标定，不能直接量取毫米尺寸。
- `outputs/grille.csv` 记录双格栅各采样带的亮度峰和弱边缘候选。终端另列出两处转向架的通道偏移。两项结果均用于人工复核。

## 其他采集

运行 `python tools/billet.py --download` 可从 [Zenodo](https://zenodo.org/records/8190119) 获取独立的铝坯轮廓样例，验证 CSV 空值和负坐标的读取。样例由原作者发布，许可见来源页面。仓库及车侧数据包不含该样例。

现有离线页面仅浏览随附样本。下一步是直接打开本地采集目录，按需读取原始分辨率，并将图上位置映射回原始扫描行。

代码和车侧数据目前均未指定再分发许可。
