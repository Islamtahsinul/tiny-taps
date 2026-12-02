"""Make the Tiny Taps app icons (PLATFORM).

    python tools/make_icons.py [--chrome PATH] [--keep]

The icon is our own digger (read from web/js/art.js through Node, so it always matches the
game) on a sky-blue rounded square with a sun. Each icon is drawn as an SVG page, captured by
headless Chrome (--screenshot) at twice the size for smooth edges, then scaled down with
Pillow. Output in web/icons/:

    icon-512.png           purpose "any": rounded square, transparent corners
    icon-192.png           the same, scaled down
    icon-maskable-512.png  purpose "maskable": full-bleed and opaque, with all the art inside
                           the inner 80% safe circle so any launcher mask shape keeps it whole

Needs Node, Chrome (or Edge) and Pillow. Temporary files go in a throwaway folder that is
deleted afterwards (--keep leaves it, for debugging).
"""

from __future__ import annotations

import argparse
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "web" / "js" / "art.js"
OUT = ROOT / "web" / "icons"
BROWSERS = [
    os.environ.get("CHROME", ""),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
]

SIZE = 512
SCALE = 2  # render at 1024 and scale down: smoother outlines than a 1x capture

# The digger pose and the part of its 250 x 180 viewBox that actually has ink in this pose
# (tracks, cab, counterweight, raised arm and loaded bucket), used to place it.
POSE = {"a1": 16, "a2": 8, "a3": 24, "load": True}
INK = (12, 25, 232, 171)  # x0, y0, x1, y1 in digger units

SKY_TOP, SKY_BOTTOM = "#8fdcfb", "#5bc0eb"
SUN, SUN_EDGE, SUN_GLOW, RAYS = "#ffc93c", "#f0a500", "#ffe58f", "#ffe082"
GRASS, GRASS_TOP = "#7bd389", "#9be3a6"


def digger_markup() -> str:
    """The digger's inner SVG from art.js, so the icon always matches the game's art."""
    code = (
        f"import {{ inner }} from {ART.as_uri()!r};"
        f"process.stdout.write(inner('digger', {{ a1: {POSE['a1']}, a2: {POSE['a2']}, a3: {POSE['a3']}, load: true }}));"
    )
    res = subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, text=True, encoding="utf-8", timeout=60)
    if res.returncode != 0 or "<" not in res.stdout:
        sys.exit(f"could not read the digger from art.js:\n{res.stderr}")
    if "style=" in res.stdout:
        sys.exit("art.js produced a style attribute (not allowed by the CSP)")
    return res.stdout


def sun(cx: float, cy: float, r: float) -> str:
    rays = "".join(
        f'<rect x="{-r * 0.13:.1f}" y="{-(r * 1.62):.1f}" width="{r * 0.26:.1f}" height="{r * 0.42:.1f}" '
        f'rx="{r * 0.13:.1f}" fill="{RAYS}" transform="rotate({i * 30})"/>'
        for i in range(12)
    )
    return (
        f'<g transform="translate({cx} {cy})">{rays}'
        f'<circle r="{r * 1.12:.1f}" fill="{SUN_GLOW}" opacity=".55"/>'
        f'<circle r="{r}" fill="{SUN}" stroke="{SUN_EDGE}" stroke-width="{max(4, r * 0.1):.1f}"/>'
        f'<circle cx="{-r * 0.28:.1f}" cy="{-r * 0.3:.1f}" r="{r * 0.36:.1f}" fill="#fff" opacity=".35"/></g>'
    )


def cloud(cx: float, cy: float, s: float) -> str:
    return (
        f'<g transform="translate({cx} {cy}) scale({s})" fill="#fff">'
        '<rect x="-50" y="-4" width="100" height="30" rx="15"/>'
        '<circle cx="-18" cy="-4" r="24"/><circle cx="14" cy="-14" r="30"/><circle cx="38" cy="4" r="20"/></g>'
    )


def place(scale: float, cx: float, cy: float) -> tuple[float, float]:
    """translate() that puts the centre of the digger's inked box at (cx, cy)."""
    x0, y0, x1, y1 = INK
    return cx - (x0 + x1) / 2 * scale, cy - (y0 + y1) / 2 * scale


def icon_svg(digger: str, maskable: bool) -> str:
    defs = (
        f'<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="{SKY_TOP}"/><stop offset="1" stop-color="{SKY_BOTTOM}"/></linearGradient>'
    )
    if maskable:
        # full bleed; everything that matters sits inside the 80% safe circle (r = 204.8)
        scale = 1.32
        tx, ty = place(scale, 258, 268)
        ground = 268 + (166 - (INK[1] + INK[3]) / 2) * scale  # where the tracks touch down
        body = (
            f'<rect width="{SIZE}" height="{SIZE}" fill="url(#sky)"/>'
            + sun(196, 150, 38)
            + cloud(352, 140, 0.62)
            + f'<path d="M-10 {ground + 6:.0f} Q 256 {ground - 22:.0f} 522 {ground + 6:.0f} L522 522 L-10 522 Z" fill="{GRASS}"/>'
            + f'<path d="M-10 {ground + 6:.0f} Q 256 {ground - 22:.0f} 522 {ground + 6:.0f}" fill="none" stroke="{GRASS_TOP}" stroke-width="8"/>'
            + f'<g transform="translate({tx:.1f} {ty:.1f}) scale({scale})">{digger}</g>'
        )
    else:
        scale = 1.62
        tx, ty = place(scale, 256, 300)
        ground = 300 + (166 - (INK[1] + INK[3]) / 2) * scale
        defs += f'<clipPath id="tile"><rect width="{SIZE}" height="{SIZE}" rx="112"/></clipPath>'
        body = (
            '<g clip-path="url(#tile)">'
            f'<rect width="{SIZE}" height="{SIZE}" fill="url(#sky)"/>'
            + sun(132, 128, 54)
            + cloud(392, 118, 0.9)
            + f'<path d="M-10 {ground + 8:.0f} Q 256 {ground - 30:.0f} 522 {ground + 8:.0f} L522 522 L-10 522 Z" fill="{GRASS}"/>'
            + f'<path d="M-10 {ground + 8:.0f} Q 256 {ground - 30:.0f} 522 {ground + 8:.0f}" fill="none" stroke="{GRASS_TOP}" stroke-width="10"/>'
            + f'<g transform="translate({tx:.1f} {ty:.1f}) scale({scale})">{digger}</g>'
            + "</g>"
        )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{SIZE}" height="{SIZE}" viewBox="0 0 {SIZE} {SIZE}">'
        f"<defs>{defs}</defs>{body}</svg>"
    )


def check_safe_zone(maskable_svg_scale: float = 1.32) -> None:
    """The maskable digger's inked box corners must sit inside the 80% safe circle."""
    tx, ty = place(maskable_svg_scale, 258, 268)
    worst = 0.0
    # sample the outline of the inked box, minus the empty top-left corner above the cab
    x0, y0, x1, y1 = INK
    pts = [(x0, 96), (x0, 126), (16, 166), (166, 166), (x1, 150), (x1, 58), (218, 44), (128, 86), (36, 42), (92, 42), (196, 171), (227, 171)]
    for x, y in pts:
        px, py = tx + x * maskable_svg_scale, ty + y * maskable_svg_scale
        worst = max(worst, math.hypot(px - 256, py - 256))
    if worst > SIZE * 0.4:
        sys.exit(f"maskable art reaches {worst:.0f}px from the centre; the safe circle is {SIZE * 0.4:.0f}px")
    print(f"maskable art stays within {worst:.0f}px of the centre (safe circle {SIZE * 0.4:.0f}px)")


def find_browser(explicit: str | None) -> str:
    for path in [explicit or "", *BROWSERS]:
        if path and Path(path).exists():
            return path
    sys.exit("Chrome or Edge not found; pass --chrome PATH")


def screenshot(browser: str, svg: str, work: Path, name: str) -> Image.Image:
    page = work / f"{name}.html"
    page.write_text(
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style>"
        f"</head><body>{svg}</body></html>",
        encoding="utf-8",
    )
    shot = work / f"{name}.png"
    profile = work / f"profile-{name}"
    cmd = [
        browser,
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--mute-audio",
        f"--user-data-dir={profile}",
        f"--force-device-scale-factor={SCALE}",
        "--default-background-color=00000000",
        f"--window-size={SIZE},{SIZE}",
        f"--screenshot={shot}",
        page.as_uri(),
    ]
    subprocess.run(cmd, capture_output=True, timeout=120)
    if not shot.exists():
        sys.exit(f"the browser did not write {shot.name}")
    with Image.open(shot) as img:
        img.load()
        out = img.convert("RGBA")
    want = SIZE * SCALE
    if out.size != (want, want):
        # some Chrome builds capture a slightly different viewport: keep the top-left square
        out = out.crop((0, 0, min(out.width, want), min(out.height, want))).resize((want, want), Image.LANCZOS)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--chrome", help="path to chrome.exe or msedge.exe")
    ap.add_argument("--keep", action="store_true", help="keep the temporary folder")
    a = ap.parse_args()

    browser = find_browser(a.chrome)
    digger = digger_markup()
    check_safe_zone()
    OUT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="tinytaps-icons-"))
    try:
        anyicon = screenshot(browser, icon_svg(digger, maskable=False), work, "any")
        mask = screenshot(browser, icon_svg(digger, maskable=True), work, "maskable")

        big = anyicon.resize((SIZE, SIZE), Image.LANCZOS)
        big.save(OUT / "icon-512.png", optimize=True)
        anyicon.resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png", optimize=True)
        # maskable icons must be fully opaque
        mask.resize((SIZE, SIZE), Image.LANCZOS).convert("RGB").save(OUT / "icon-maskable-512.png", optimize=True)
    finally:
        if a.keep:
            print("kept", work)
        else:
            shutil.rmtree(work, ignore_errors=True)

    for name in ("icon-192.png", "icon-512.png", "icon-maskable-512.png"):
        with Image.open(OUT / name) as img:
            print(f"{name}: {img.width}x{img.height} {img.mode}, {(OUT / name).stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
