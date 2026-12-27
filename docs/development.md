# 维护与验证

工作台提供中文和英文两个离线 HTML，以及一个独立 Node 命令行程序。源代码使用原生 TypeScript 模块，构建时内嵌后台脚本、样件、配准表和 LAZ 解码器。运行时无需安装服务、拉取字体或下载算法。

## 从哪一层开始改

| 需求 | 先看这些模块 | 验证重点 |
| --- | --- | --- |
| 文件格式与采集分组 | `catalog.ts`、`data.ts`、`model.ts` | 用短样本覆盖字节序、截断、尺寸与缺帧。先验证单文件，再验证序列和 ZIP |
| 原值、坐标与标定 | `raster.ts`、`window.ts`、`scale.ts`、`cut.ts` | 旋转、色阶和画布抽样不能改变原始样本。再次裁剪仍应能回到来源 |
| 加入一种检测 | `plan.ts`、检测计算模块、`batch.ts`、`batch-output.ts` | 在单项与批量路径共用校验、计算、单位和结果。旧方案若会被静默改义，需使用新版本 |
| 浏览器交互 | `workspace.ts`、`shell.ts`、`client.ts`、`worker.ts` | 只在适用数据上显示操作。切换文件、取消和关闭窗口后，迟到的结果不能覆盖新数据 |
| 移机、标注和复查 | `project.ts`、`project-pack.ts`、`notes.ts`、`evidence.ts` | 保存条件及原始位置。验证失败时当前视图应能继续使用 |
| 性能和体积 | `scripts/build.mjs`、`scripts/sample-data.mjs`、`tiles.ts`、`renderer.ts` | 解码留在后台。查看器与命令行使用同一算法。内置数据应逐值一致 |

模块名未标路径时位于 `app/`。交互层用 `import type` 引用数据引擎，计算模块可直接接收引擎实例。构建会检查主界面不会引入文件目录与底层解码器。图像读取接口见 `Engine.layer`，数值窗口见 `readWindow`，任务参数和结果见 `Methods`，批量执行入口见 `runGroup`。

## 验证范围

在仓库根目录安装 Node 依赖，再执行所需命令。浏览器测试使用本机 Edge、Chrome 或 Chromium，必要时通过 `LINESCAN_BROWSER` 指定可执行文件。

```sh
npm ci
npm run check
node --test test/laser-standard.test.mjs
npm run build
npm run test:browser -- --only=laser,planes
npm run test:browser -- --only=processing,register
npm run test:browser -- --only=rawlines,lifetime
npm run format:check
npm run verify
npm run bundle
npm run test:examples
```

`npm run bundle` 生成两份离线页面、命令行、无实拍版 ZIP、独立接缝工程、[模拟样件包](examples.md)与 `SHA256SUMS.txt`。普通 `npm run build` 只生成前三个程序并更新其校验表。发布时使用完整构建的校验表列出的文件。`test:examples` 将实际压缩包解到 `work/` 新目录中，用构建出来的命令行复算，逐组比对超限、复核、正常、跳过与未设限五种结果。样件来自明确列出的生成器和示例方案，无需下载真实采集。

只需要模拟示例时，执行 `npm run build:synthetic`。程序生成在 `dist/synthetic/`。这个构建也能在没有 `assets/` 和 `datasets/` 的检出目录完成。保留 `docs/plans/strip.lsw.json`、`docs/laz-perf-LICENSE.txt`、`NOTICE.md` 和 `LICENSE`。首页示例打开模拟量规。灰度、激光与点云文件仍可自行导入，原车侧的指纹识别、内置位置对照和转向架示例不可用。两种构建的第三方许可相同。

- `--only=` 只运行列出的场景，使用最近一次构建。全部名称见 `test/browser.mjs` 的 `cases`。结果和截图保存在 `work/browser/`。建议修复后同时做单独启动和完整运行，避免测试依赖前一个场景的状态。
- `npm run verify` 包括类型检查、单元测试、构建、独立命令行和离线浏览器测试。默认走软件渲染。设置环境变量 `LINESCAN_WEBGL=1` 后重跑浏览器场景，检查 WebGL 路径。
- 构建按实际运行时依赖检查循环引用，纯类型引用不计入。`lifetime` 场景在打开数据组、工具和定位菜单后切换数据，再关闭工作区。浏览器请求回收后，旧的读取对象应不再被菜单引用。
- 已恢复车侧数据时，运行 `npm run test:sample` 和 `npm run test:sample:browser`。也可只运行 `npm run test:browser -- --only=sample`。这些测试需要较多内存和时间。外部样本的获取、授权及限制见各功能文档。
- [全程索引](../datasets/20240301/supplement/README.md)独立于工作台构建。用 `python tools/restore.py --complete` 恢复两次采集，运行 `node scripts/acquisition.mjs` 生成离线 HTML 和逐帧 CSV。将 `LINESCAN_BROWSER` 设为 Chromium 系浏览器路径，执行 `node test/acquisition.mjs` 离线核对帧号、分包链接和特殊边界。测试也可直接接收包含两个发布附件的目录。
- 已有[铁路 LAZ](viewer.md#大型点云分段)时可运行 `node test/sample-las.mjs data/external/RAILDATA.laz`，比对全部 XYZ 和回波强度与独立解码结果的摘要。运行 `node test/sample-pages.mjs data/external/RAILDATA.laz` 会取前 12,137,519 点生成两份临时点云，验证二进制 PLY 和 PCD 的七段坐标逐字节一致。工作目录需约 600 MB 空间，结束后清理这两份临时文件。
- 代码和模拟样本可以重建。现场数据、第三方参考数据、工作目录、依赖和构建文件各自保存，验证打包清单时应避免混入测试缓存。
