"""Fallback 截图脚本：用 Win32 PrintWindow 直接抓取指定窗口内容（不受遮挡 / 屏外影响）。

常规场景优先使用 cua-driver MCP 的 get_window_state(screenshot_out_file) 与 zoom；
仅当无 MCP 环境、或需要 >500px 无 padding 整数倍放大时使用本脚本。

用法:
  python win_shot.py --hwnd <HWND> <out.png> [x y w h [factor]]
  python win_shot.py "<title>" <out.png> [x y w h [factor]]
"""
import ctypes
import ctypes.wintypes as wt
import struct
import sys
import zlib

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD), ("biWidth", wt.LONG), ("biHeight", wt.LONG),
        ("biPlanes", wt.WORD), ("biBitCount", wt.WORD), ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD), ("biXPelsPerMeter", wt.LONG),
        ("biYPelsPerMeter", wt.LONG), ("biClrUsed", wt.DWORD),
        ("biClrImportant", wt.DWORD),
    ]


def chunk(tag, data):
    return (struct.pack(">I", len(data)) + tag + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))


def save_png(path, wd, ht, raw_bgra):
    rows = []
    for row in range(ht):
        start = row * wd * 4
        line = bytearray(wd * 3 + 1)
        src = raw_bgra[start:start + wd * 4]
        line[1::3] = src[2::4]
        line[2::3] = src[1::4]
        line[3::3] = src[0::4]
        rows.append(bytes(line))
    scanlines = b"".join(rows)
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", wd, ht, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(scanlines, 6))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
    return len(png)


def grab(hwnd):
    rect = wt.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    wd, ht = rect.right - rect.left, rect.bottom - rect.top
    hdc = user32.GetWindowDC(hwnd)
    memdc = gdi32.CreateCompatibleDC(hdc)
    bmp = gdi32.CreateCompatibleBitmap(hdc, wd, ht)
    gdi32.SelectObject(memdc, bmp)
    # PW_RENDERFULLCONTENT = 2
    ok = user32.PrintWindow(hwnd, memdc, 2)
    bi = BITMAPINFOHEADER()
    bi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.biWidth = wd
    bi.biHeight = -ht
    bi.biPlanes = 1
    bi.biBitCount = 32
    buf = ctypes.create_string_buffer(wd * ht * 4)
    gdi32.GetDIBits(memdc, bmp, 0, ht, buf, ctypes.byref(bi), 0)
    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(memdc)
    user32.ReleaseDC(hwnd, hdc)
    return ok, wd, ht, buf.raw


def crop_raw(raw, wd, ht, x, y, w, h):
    """从整窗 BGRA 里裁一块，坐标越界自动收敛。"""
    x = max(0, min(x, wd - 1)); y = max(0, min(y, ht - 1))
    w = max(1, min(w, wd - x)); h = max(1, min(h, ht - y))
    stride = wd * 4
    out = bytearray(w * h * 4)
    for row in range(h):
        src = (y + row) * stride + x * 4
        out[row * w * 4:(row + 1) * w * 4] = raw[src:src + w * 4]
    return bytes(out), w, h


def scale_raw(raw, w, h, factor):
    """最近邻放大，用于看清小字号。"""
    if factor <= 1:
        return raw, w, h
    ow, oh = w * factor, h * factor
    out = bytearray(ow * oh * 4)
    for row in range(h):
        line = raw[row * w * 4:(row + 1) * w * 4]
        wide = bytearray(w * factor * 4)
        for col in range(w):
            px = line[col * 4:col * 4 + 4]
            for k in range(factor):
                wide[(col * factor + k) * 4:(col * factor + k) * 4 + 4] = px
        for k in range(factor):
            out[(row * factor + k) * ow * 4:(row * factor + k + 1) * ow * 4] = wide
    return bytes(out), ow, oh


if __name__ == "__main__":
    args = sys.argv[1:]
    if len(args) >= 3 and args[0] == "--hwnd":
        try:
            hwnd = int(args[1], 0)
        except ValueError as exc:
            raise SystemExit(f"invalid --hwnd value: {args[1]}") from exc
        if hwnd <= 0:
            raise SystemExit(f"invalid --hwnd value: {args[1]}")
        out = args[2]
        crop_args = args[3:]
    elif len(args) >= 2:
        title = args[0]
        out = args[1]
        hwnd = user32.FindWindowW(None, title)
        if not hwnd:
            raise SystemExit("window not found: " + title)
        crop_args = args[2:]
    else:
        raise SystemExit("usage: win_shot.py (--hwnd <HWND> | <title>) <out.png> [x y w h [factor]]")

    ok, wd, ht, raw = grab(hwnd)
    if len(crop_args) >= 4:
        x, y, w, h = (int(v) for v in crop_args[0:4])
        factor = int(crop_args[4]) if len(crop_args) >= 5 else 1
        raw, wd, ht = crop_raw(raw, wd, ht, x, y, w, h)
        raw, wd, ht = scale_raw(raw, wd, ht, factor)
    n = save_png(out, wd, ht, raw)
    # 判断是否全黑
    sample = raw[::4099][:2000]
    nonzero = sum(1 for b in sample if b)
    print(f"printwindow={ok} size={wd}x{ht} {n//1024}KB nonzero_sample={nonzero}/{len(sample)}")
