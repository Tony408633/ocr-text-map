"""把 修改版/src 打包成“单文件版”，双击就能用，也能挂到任何静态空间。

产物：
  修改版/index.html        —— 单文件（内联 CSS + 打包 JS），file:// 也能运行
  docs/v2/index.html       —— GitHub Pages 用，离线演示可用
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "修改版" / "src"
OUT_DIR = ROOT / "修改版"
PAGES_DIR = ROOT / "docs" / "v2"
TMP = ROOT / ".tmp" / "v2"


def run_esbuild(entry: Path, target: Path) -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    command = [
        "npx",
        "--yes",
        "esbuild",
        str(entry),
        "--bundle",
        "--format=iife",
        "--target=es2019",
        "--minify",
        f"--outfile={target}",
    ]
    result = subprocess.run(command, cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace", shell=True)
    if result.returncode != 0 or not target.is_file():
        print(result.stdout[-800:])
        print(result.stderr[-800:])
        raise SystemExit("esbuild 打包失败")


def inline(template: str, css: str, js: str) -> str:
    html = template
    html = html.replace(
        '<link rel="stylesheet" href="./styles.css">',
        f"<style>\n{css}\n</style>",
    )
    html = html.replace(
        '<script type="module" src="./app.js"></script>',
        f"<script>\n{js}\n</script>",
    )
    return html


def main() -> None:
    css = (SRC / "app.css").read_text(encoding="utf-8")
    template = (SRC / "index.html").read_text(encoding="utf-8")

    bundle = TMP / "app.bundle.js"
    run_esbuild(SRC / "app.js", bundle)
    js = bundle.read_text(encoding="utf-8")
    html = inline(template, css, js)

    (OUT_DIR / "index.html").write_text(html, encoding="utf-8")
    print(f"修改版/index.html  {len(html) / 1024:.0f} KB")

    PAGES_DIR.mkdir(parents=True, exist_ok=True)
    (PAGES_DIR / "index.html").write_text(html, encoding="utf-8")
    for name in ("manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"):
        source = OUT_DIR / name
        if source.is_file():
            shutil.copyfile(source, PAGES_DIR / name)
    redirect_dir = ROOT / "docs" / "m"
    redirect_dir.mkdir(parents=True, exist_ok=True)
    (redirect_dir / "index.html").write_text(
        "<!doctype html><meta charset=utf-8><title>纸伴 · 简化版</title>"
        "<meta http-equiv=refresh content='0;url=../v2/'>"
        "<a href='../v2/'>打开纸伴简化版</a>",
        encoding="utf-8",
    )
    print(f"docs/v2/index.html  {len(html) / 1024:.0f} KB")
    print("docs/m/index.html  -> ../v2/")


if __name__ == "__main__":
    main()
