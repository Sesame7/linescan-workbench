# LineScan Workbench

[中文](README.md) · [Releases](https://github.com/Sesame7/linescan-workbench/releases/tag/v1.0.0) · [Examples](docs/examples.md) · [License scope](NOTICE.md)

Open line scans, laser profiles and point clouds in a desktop browser. Follow an unusual reading from a report to the original frame, row and point. Save the inspection plan to check the next capture in the same way.

**[Download the English viewer](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Workbench-en.html)** · [中文离线版](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Workbench.html) · [Panel project](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/panel.lsw-project.zip) · [All examples](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Examples.zip)

Save the HTML file and open it locally. It works offline and keeps your data on your machine. For folder selection, use Chrome or Edge. Choose **Explore samples** to start without any files. The [synthetic edition](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Synthetic.zip) includes both viewers and the CLI without the embedded rail vehicle sample or its lookup tables.

![Aligned intensity and height images of a rail vehicle. The strip below marks the current view in the full scan.](docs/workbench-en.jpg)

## Try a panel inspection

Drop [panel.lsw-project.zip](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/panel.lsw-project.zip) into the viewer without extracting it. Choose **Verify and restore**, press **A** and click **Run**. Open the gap result for `02-shift` and select the first interval. You can see where the gap widens on rows 111–145, across a frame boundary. Rows and columns start at zero.

| Simulated part | Expected result |
| --- | --- |
| 01-fit | All 512 rows pass. Gap is about 3.2 mm and flush is about +0.07 mm. |
| 02-shift | Gap exceeds the limits on 82 rows, flush on 71 and angle on 45. The isolated reading at row 489 is reported separately. |
| 03-review | 73 rows require review. Missing returns, ambiguous grooves and an unreliable reference surface can prevent a measurement. |

These limits are for checking the example. Use independently verified calibration and tolerances for your own parts.

## Work with a capture

| Task | Controls |
| --- | --- |
| Navigate | **F** fits the data. **J** jumps to a source row, column or point number. **L** links the views and profiles. |
| Check acquisition | **Q** checks coverage, exposure, detail and repeated data. **C** examines timing, encoder readings and channel alignment. |
| Measure | **M** opens the measurement tools. **B** measures a series of profiles and locates excursions. |
| Inspect a surface | **R** selects a region. **T** filters points, fits a reference plane and measures connected regions. **G** opens the surface tools for supported scans. |
| Reuse results | **Ctrl+S** saves the project. Keep the originals alongside a linked project, or include up to 256 MiB of source files in a portable archive. Use **A** for batch inspections and offline reports. |

Inputs include BMP, PNG, JPEG, TIFF, PGM, PFM, RAW, CSV, NPY, NPZ, PLY, PCD, XYZ, XYZI, PTS, LAS, LAZ, OBJ and STL. See the [format notes](docs/viewer.md), [row layouts](docs/raw.md) and [scan tables](docs/tables.md) for supported variants and limits. The detailed guides are in Chinese.

## Run the same checks from a terminal

Download the [standalone CLI](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-CLI.mjs) and extract the outer [examples archive](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/LineScan-Examples.zip) once. Place the CLI in that directory and run these commands there with Node.js 24 or later. Choose fresh output directories.

```sh
node LineScan-CLI.mjs --project panel.lsw-project.zip --out saved-group
node LineScan-CLI.mjs --plan plans/joint.lsw.json --pictures --out all-panels samples/joint-scenes.zip
```

The first command repeats the saved group. The second checks all three parts and includes images in the results.

## Explore a real scan

The [rail vehicle body sample](datasets/20240301/README.md) contains 608 files from two passes in opposite directions. Open all 26 ZIP files together or restore the files locally. In **OUT**, choose **Dual** and jump to intensity frame 132, row 949. The aligned height reading is in frame 133, row 794. **Passes** compares corresponding regions using an estimated alignment.

For both complete passes, open the [2.8 MB offline index](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-20240301-Index.html) and choose **English**. It includes per-frame download links, auxiliary vehicles, sparse returns, background and radar plots.

The scan lacks a verified distance scale along the vehicle. Treat the surface as relative geometry. The identity of the vehicle across passes has not been independently confirmed. The grille counts and low-coverage intervals are useful for review and do not establish a mechanical fault.

To restore the images, allow about 10 GB of free space and use Python 3.11 or later. The script verifies the archives and individual files against SHA-256 manifests. You can rerun it after an interruption.

```sh
git clone https://github.com/Sesame7/linescan-workbench.git
cd linescan-workbench
python tools/restore.py
python tools/restore.py --verify
```

For all 1,484 original files, extract the [restore kit](https://github.com/Sesame7/linescan-workbench/releases/download/data-20240301-supplement-v1/LineScan-Restore-20240301.zip) or use this repository. Allow 24 GB of free space. Run `python tools/restore.py --complete`, then `python tools/restore.py --complete --verify` to check the result offline. See the [dataset notes](datasets/20240301/supplement/README.md#english) for scope and limitations.

## Build and test

Use Node.js 24 or later and a local Chromium browser. Set `LINESCAN_BROWSER` to its executable if needed. The main test suite runs without the full vehicle dataset.

```sh
npm ci
npm run verify
npm run bundle
npm run test:examples
```

The release files and [SHA-256 checksums](https://github.com/Sesame7/linescan-workbench/releases/download/v1.0.0/SHA256SUMS.txt) are in `dist/`. Run `npm run build:synthetic` for a build without real capture assets. After restoring the vehicle data, run `npm run test:sample` and `npm run test:sample:browser` to check both passes. See the [maintenance guide](docs/development.md) for other datasets and test options.

## License

[MIT](LICENSE) applies only to original software code by Sesame7. Rail vehicle captures, derived material, standalone data, documentation and third-party materials are outside this grant. See [NOTICE.md](NOTICE.md) for details. The viewer includes software notices in the information menu before a file is opened.
