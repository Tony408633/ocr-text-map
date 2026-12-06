# 纸伴 · 简化版（修改版）

只有两个界面的盲人读书工具。原版 `前端/` 完全保留，这个目录是独立的一版。

## 两个界面

1. **读**：状态一行、当前行大字、开始/停止自动朗读、上一行、朗读/暂停、下一行、加批注。
2. **全部**：继续阅读、演示内容、拍一页、语音指令、书架（改名/跳页/删除）、批注（听/改/删）、
   蓝牙耳机、手势控制、阅读设置、手机连接、统计与备份。

## 手势控制（gesture-engine）

`src/lib/gesture-engine.js` 是接入的离线手势引擎（MediaPipe Hands + OCR 文字地图），
由 `src/app.js` 里的「手势控制」面板驱动：

| 手势 | 动作 |
| --- | --- |
| 食指上下移动 | 上一行 / 下一行 |
| 食指划过行尾 | 进入下一行 |
| 纵向跨两行 | 漏读接管（只按 X 坐标） |
| 纵向跨三行以上 | 跳读 |
| 双手食指按住 | 框选，读出选中文字；文字会预填到「加批注」 |
| 五指张开 0.5 秒 | 暂停；再动一下食指继续 |

实现要点：

- 文字地图来自当前页 OCR 的 `lines[].bbox`；没有坐标的演示页会自动生成等距虚拟坐标。
- 引擎回调 `onWordFocus`（focus / missed_line / skip_line）、`onHistory`（next_line / read_up / pause / resume）、
  `onSelection` 全部接进了阅读状态，所以手势和按钮、耳机按键改的是同一份进度。
- 手势用**前摄像头**，自动扫描用**后摄像头**；两者互斥，开启一个会关掉另一个并释放摄像头。
- 模型首次从 jsDelivr 加载（失败自动换 unpkg），约 10MB；之后走缓存。
- `file://` 双击打开时浏览器不给摄像头，手势会提示改用隧道/局域网地址。

## 目录

```
修改版/
├── index.html              打包产物（单文件，双击可用）
├── manifest.webmanifest
├── icon-*.png
└── src/
    ├── index.html          模板
    ├── app.css
    ├── app.js              两个界面的全部逻辑
    └── lib/                api/store/voice/ui/input/media/autoscan/devices + gesture-engine
```

## 重新打包

```powershell
python tools\build_v2.py      # 生成 修改版/index.html 与 docs/v2/index.html
python tools\build_pages.py   # 重新生成整个 Pages 站（自动带上 /v2）
```

## 打开方式

| 场景 | 地址 |
| --- | --- |
| 双击（离线演示） | `修改版/index.html` |
| 本机完整功能 | `http://127.0.0.1:8090/v2/` |
| 手机（完整功能） | 隧道地址 + `/m` |
| 手机（只看界面） | `https://<账号>.github.io/ocr-text-map/v2/` |
